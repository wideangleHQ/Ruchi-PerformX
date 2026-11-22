import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axiosClient from '@/api/client';
import { renderWithQuery } from '@/test/kpi-fixtures';
import { nav } from '@/test/navigation';
import type { ExperimentDetail } from '@/api/workflows';
import { ExperimentsPanel } from '@/components/rnd/experiments-panel';
import { ProjectWizard } from '@/components/projects/ProjectWizard';

vi.mock('next/navigation', async () => (await import('@/test/navigation')).navigationMock);
vi.mock('@/api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() } }));
const auth = vi.hoisted(() => ({ user: { id: 'me', role: 'MD' } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }));

const get = vi.mocked(axiosClient.get);
/** Anything a test does not script: the history list is an empty page, everything else an empty list. */
const other = (url: unknown) => ({ data: String(url).startsWith('/audit') ? { data: [], total: 0, page: 1, limit: 10 } : [] });
const post = vi.mocked(axiosClient.post);

const row = { id: 'x1', project_id: 'p1', title: 'Dough hydration', objective: 'Find the ratio', hypothesis: 'h', expected_outcome: 'e', stage: 'ANALYSIS', priority: 'HIGH', owner_id: 'o', owner: { id: 'o', full_name: 'Owner' }, project: { id: 'p1', title: 'Bakery R&D' }, start_date: null, due_date: null, review_state: 'SUBMITTED', updated_at: '2026-11-01T00:00:00Z' };
const detail = (permissions: Partial<ExperimentDetail['permissions']>): ExperimentDetail => ({
  ...(row as unknown as ExperimentDetail), findings: 'F', observations: null, conclusion: 'C', review_comment: null, reviewed_by: null, members: [], updates: [], documents: [],
  permissions: { edit_plan: false, edit_write_up: false, review: false, submit: false, ...permissions },
});

beforeEach(() => {
  vi.clearAllMocks();
  nav.params = new URLSearchParams();
  auth.user = { id: 'me', role: 'MD' };
  get.mockImplementation(async (url) => {
    if (url === '/rnd/experiments') return { data: { data: [row], total: 1, page: 1, limit: 20, hasMore: false } };
    return other(url);
  });
});

describe('experiments', () => {
  it('lists experiments with their stage and review state, and opens one from a deep link', async () => {
    nav.params = new URLSearchParams('experiment=x1');
    get.mockImplementation(async (url) => ({ data: url === '/rnd/experiments' ? { data: [row], total: 1, page: 1, limit: 20, hasMore: false } : url === '/rnd/experiments/x1' ? detail({ review: true }) : other(url).data }));
    renderWithQuery(<ExperimentsPanel />);
    expect((await screen.findAllByText('Dough hydration')).length).toBeGreaterThan(0);
    expect(await screen.findByText('Findings and conclusion')).toBeInTheDocument();
  });

  it('gives the reviewer approve, return and reject, and sends the comment with a return', async () => {
    nav.params = new URLSearchParams('experiment=x1');
    get.mockImplementation(async (url) => ({ data: url === '/rnd/experiments' ? { data: [row], total: 1, page: 1, limit: 20, hasMore: false } : url === '/rnd/experiments/x1' ? detail({ review: true }) : other(url).data }));
    post.mockResolvedValue({ data: detail({}) });
    renderWithQuery(<ExperimentsPanel />);
    const returnBtn = await screen.findByRole('button', { name: 'Return for changes' });
    expect(returnBtn).toBeDisabled();
    await userEvent.type(screen.getByPlaceholderText(/Comment/), 'Redo the control');
    await userEvent.click(returnBtn);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/rnd/experiments/x1/review', { action: 'RETURN', comment: 'Redo the control' }));
  });

  it('shows no review or submit controls to someone without the permission', async () => {
    nav.params = new URLSearchParams('experiment=x1');
    get.mockImplementation(async (url) => ({ data: url === '/rnd/experiments' ? { data: [row], total: 1, page: 1, limit: 20, hasMore: false } : url === '/rnd/experiments/x1' ? detail({}) : other(url).data }));
    renderWithQuery(<ExperimentsPanel />);
    await screen.findByText('Findings and conclusion');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit for review' })).toBeNull();
    expect(screen.getByText('Waiting for the MD office.')).toBeInTheDocument();
  });

  it('says so when nothing matches', async () => {
    get.mockImplementation(async () => ({ data: { data: [], total: 0, page: 1, limit: 20, hasMore: false } }));
    renderWithQuery(<ExperimentsPanel />);
    expect(await screen.findByText(/No experiments match/)).toBeInTheDocument();
  });
});

describe('project wizard', () => {
  it('will not leave the basics step until the required fields are filled', async () => {
    renderWithQuery(<ProjectWizard />);
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Project name is required')).toBeInTheDocument();
    expect(screen.queryByText('Department')).toBeNull();
  });

  it('creates the project, then the planning rows, and names what failed', async () => {
    post.mockImplementation(async (url) => {
      if (url === '/projects') return { data: { id: 'p9' } };
      if (String(url).endsWith('/planning/budget')) throw { response: { data: { message: 'The planned amount has to be more than zero' } } };
      return { data: {} };
    });
    renderWithQuery(<ProjectWizard />);
    const [name] = screen.getAllByRole('textbox');
    await userEvent.type(name!, 'Bakery line');
    await userEvent.type(screen.getByPlaceholderText(/One line on what success/), 'Launch');
    const boxes = screen.getAllByRole('textbox');
    await userEvent.type(boxes[3]!, 'Scope');
    const dates = document.querySelectorAll('input[type="date"]');
    await userEvent.type(dates[1] as HTMLInputElement, '2027-03-31');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: /Add budget line/ }));
    const budgetInputs = document.querySelectorAll('input');
    await userEvent.type(budgetInputs[0]!, 'Gear');
    await userEvent.type(budgetInputs[1]!, 'Camera');
    await userEvent.type(document.querySelector('input[type="number"]') as HTMLInputElement, '100');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByText(/did not go through/)).toBeInTheDocument();
    expect(screen.getByText(/Budget Gear: The planned amount/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/projects', expect.objectContaining({ title: 'Bakery line', deadline: '2027-03-31' }));
  });
});
