import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axiosClient from '@/api/client';
import { renderWithQuery } from '@/test/kpi-fixtures';
import { nav } from '@/test/navigation';
import { notificationHref } from '@/lib/notification-links';
import type { AssetLifecycleView, EventPlan, ProjectPlanning } from '@/api/workflows';
import { EventPlanPanel } from '@/components/events/EventPlanPanel';
import { PlanningPanel } from '@/components/projects/PlanningPanel';
import { AssetLifecycleDetail } from '@/components/assets/lifecycle-detail';
import { DecisionBox } from './parts';

vi.mock('next/navigation', async () => (await import('@/test/navigation')).navigationMock);
vi.mock('@/api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));
const auth = vi.hoisted(() => ({ user: { id: 'me', role: 'MD' } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }));

const get = vi.mocked(axiosClient.get);
const post = vi.mocked(axiosClient.post);

const person = (id: string, full_name: string) => ({ id, full_name });

beforeEach(() => {
  vi.clearAllMocks();
  nav.params = new URLSearchParams();
  auth.user = { id: 'me', role: 'MD' };
  get.mockResolvedValue({ data: [] });
});

describe('DecisionBox', () => {
  it('keeps reject and return off until there is a comment', async () => {
    const onDecide = vi.fn();
    render(<DecisionBox busy={false} onDecide={onDecide} actions={[{ key: 'APPROVE', label: 'Approve' }, { key: 'REJECT', label: 'Reject', needsComment: true }]} />);
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onDecide).toHaveBeenLastCalledWith('APPROVE', '');
    await userEvent.type(screen.getByPlaceholderText(/Comment/), 'too high');
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onDecide).toHaveBeenLastCalledWith('REJECT', 'too high');
  });
});

const plan = (state: string, over: Partial<NonNullable<EventPlan['plan']>> = {}): EventPlan => ({
  event: { id: 'e1', name: 'Launch' },
  plan: {
    state: state as never, objectives: 'Launch the range', department_id: null, owner: person('o', 'Owner'), revision: 1, approved_budget: state === 'APPROVED' ? '100.00' : null,
    estimated_total: '100.00', can_edit_budget: state !== 'SUBMITTED', decision_comment: null,
    spending: { estimated: '100.00', actual: '0.00', variance: '-100.00', variance_pct: null, over_budget: false }, ...over,
  },
  lines: [{ id: 'l1', category: 'Venue', description: 'Hall', amount: '100.00', vendor_id: null, vendor_name: null }],
  by_category: [], approvals: [], documents: [],
});

describe('event budget plan', () => {
  it('offers to start a plan on an old event, but only to people who manage it', () => {
    const none: EventPlan = { plan: null, event: { id: 'e1', name: 'Old' } };
    const { unmount } = renderWithQuery(<EventPlanPanel eventId="e1" data={none} canManage isMd={false} />);
    expect(screen.getByRole('button', { name: 'Start budget plan' })).toBeInTheDocument();
    unmount();
    renderWithQuery(<EventPlanPanel eventId="e1" data={none} canManage={false} isMd={false} />);
    expect(screen.queryByRole('button', { name: 'Start budget plan' })).toBeNull();
  });

  it('shows the MD a decision on a submitted budget and sends the comment with a rejection', async () => {
    post.mockResolvedValue({ data: plan('REJECTED') });
    renderWithQuery(<EventPlanPanel eventId="e1" data={plan('SUBMITTED')} canManage isMd />);
    expect(screen.getByText('Your decision')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add line' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
    await userEvent.type(screen.getByPlaceholderText(/Comment/), 'Over budget');
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/events/e1/plan/decision', { action: 'REJECT', comment: 'Over budget' }));
  });

  it('hides the decision from everyone but the MD, and says spending is held until approval', () => {
    renderWithQuery(<EventPlanPanel eventId="e1" data={plan('SUBMITTED')} canManage isMd={false} />);
    expect(screen.queryByText('Your decision')).toBeNull();
    expect(screen.getByText(/Expenses cannot be logged until the budget is approved/)).toBeInTheDocument();
  });

  it('asks for a reason before an approved budget goes back for a change', async () => {
    post.mockResolvedValue({ data: plan('SUBMITTED') });
    renderWithQuery(<EventPlanPanel eventId="e1" data={plan('APPROVED')} canManage isMd={false} />);
    const send = screen.getByRole('button', { name: 'Submit change request' });
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByPlaceholderText(/Why does the budget/), 'Venue costs more');
    await userEvent.click(send);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/events/e1/plan/submit', { comment: 'Venue costs more' }));
  });
});

const planning = (over: Partial<ProjectPlanning> = {}, permissions = { plan: true, release_money: false }): ProjectPlanning => ({
  project: { id: 'p1', title: 'P', status: 'ACTIVE' }, locked: false,
  budget: { lines: [{ id: 'b1', category: 'Gear', description: 'Camera', planned_amount: '100.00', allocated_amount: '40.00', spent_amount: '10.00' }], totals: { planned: '100.00', allocated: '40.00', spent: '10.00', unallocated: '60.00', remaining: '30.00' } },
  resources: { items: [], short: 0 }, risks: { items: [], open: 0, blockers_open: 0 }, documents: [], permissions, ...over,
});

describe('project planning', () => {
  it('shows planned against allocated and spent, and lets only the MD office edit the money columns', async () => {
    get.mockResolvedValue({ data: planning({}, { plan: true, release_money: false }) });
    const { unmount } = renderWithQuery(<PlanningPanel projectId="p1" />);
    expect(await screen.findByText('Not yet allocated')).toBeInTheDocument();
    expect(screen.getByText('60.00')).toBeInTheDocument();
    expect(screen.queryByLabelText('Amount')).toBeNull();
    unmount();
    get.mockResolvedValue({ data: planning({}, { plan: true, release_money: true }) });
    renderWithQuery(<PlanningPanel projectId="p1" />);
    expect((await screen.findAllByLabelText('Amount')).length).toBe(2);
  });

  it('is read only on a closed project and explains a refusal for non-members', async () => {
    get.mockResolvedValue({ data: planning({ locked: true }) });
    const { unmount } = renderWithQuery(<PlanningPanel projectId="p1" />);
    expect(await screen.findByText(/planning is read-only/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add line' })).toBeNull();
    unmount();
    get.mockRejectedValue({ response: { status: 403 } });
    renderWithQuery(<PlanningPanel projectId="p1" />);
    expect(await screen.findByText(/visible to the project team/)).toBeInTheDocument();
  });
});

const asset = (over: Partial<AssetLifecycleView> = {}): AssetLifecycleView => ({
  asset: { id: 'a1', label: 'MacBook', asset_type: 'HARDWARE', notes: null },
  custodian: person('holder', 'Holder'), department: { id: 'd1', name: 'Sales' },
  lifecycle: { asset_tag: 'LT-1', category: 'Laptop', make_model: null, serial_number: null, specifications: null, purchase_date: null, purchase_cost: null, supplier: null, warranty_until: null, next_service_due: null, condition: 'GOOD', availability: 'IN_USE', retired_at: null, disposal_method: null },
  timeline: [], requests: [], documents: [],
  permissions: { register: false, edit: true, request: true, decide: true, edit_cost: true }, ...over,
});
const request = (by: string) => ({ id: 'r1', kind: 'RETIRE', status: 'PENDING' as const, reason: 'old', disposal_method: null, to_department: null, requested_by: person(by, 'Asker'), decided_by: null, decision_comment: null, created_at: '2026-11-01T00:00:00Z' });

describe('asset record', () => {
  it('offers registration when the asset has no lifecycle yet', async () => {
    get.mockImplementation(async (url) => ({ data: url === '/assets/a1/lifecycle' ? asset({ lifecycle: null, permissions: { register: true, edit: false, request: false, decide: false, edit_cost: true } }) : [] }));
    renderWithQuery(<AssetLifecycleDetail assetId="a1" />);
    expect(await screen.findByText('Register this asset')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Register' })).toBeInTheDocument();
  });

  it('lets an approver decide someone else\'s request, and never their own', async () => {
    get.mockImplementation(async (url) => ({ data: url === '/assets/a1/lifecycle' ? asset({ requests: [request('other')] }) : [] }));
    const { unmount } = renderWithQuery(<AssetLifecycleDetail assetId="a1" />);
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument();
    unmount();
    get.mockImplementation(async (url) => ({ data: url === '/assets/a1/lifecycle' ? asset({ requests: [request('me')] }) : [] }));
    renderWithQuery(<AssetLifecycleDetail assetId="a1" />);
    expect(await screen.findByText('Someone else has to approve this.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('shows the repair form instead of the send-for-repair box while in repair', async () => {
    const a = asset();
    get.mockImplementation(async (url) => ({ data: url === '/assets/a1/lifecycle' ? { ...a, lifecycle: { ...a.lifecycle!, availability: 'IN_REPAIR' } } : [] }));
    renderWithQuery(<AssetLifecycleDetail assetId="a1" />);
    expect(await screen.findByRole('button', { name: 'Back in service' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send for repair' })).toBeNull();
  });
});

describe('notification links', () => {
  it('lands on the record for the Phase 3 entity types', () => {
    const n = (entityType: string, entityId: string) => ({ entityType, entityId });
    expect(notificationHref(n('event', 'e1'))).toBe('/events/e1');
    expect(notificationHref(n('experiment', 'x1'))).toBe('/rnd?experiment=x1');
    expect(notificationHref(n('asset_item', 'a1'))).toBe('/assets/a1');
  });
});
