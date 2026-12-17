import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axiosClient from '@/api/client';
import { makeDetail, makeKpi, renderWithQuery, quietGet } from '@/test/kpi-fixtures';
import { nav } from '@/test/navigation';
import { KpiRegister } from './kpi-register';
import { KpiAnalyticsView } from './kpi-analytics';
import { KpiDetailSheet } from './kpi-detail-sheet';

vi.mock('next/navigation', async () => (await import('@/test/navigation')).navigationMock);
vi.mock('@/api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));
const auth = vi.hoisted(() => ({ user: { id: 'user-1', role: 'HOD' } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }));

const get = vi.mocked(axiosClient.get);
const patch = vi.mocked(axiosClient.patch);

const row = (over = {}) => ({
  ...makeKpi({ id: 'k1', name: 'Resolution time', status: 'PUBLISHED', mode: 'QUANTITATIVE', target_value: '4', unit_symbol: 'h', weight: '30', period: 'MONTHLY' }),
  department_name: 'Support',
  measured: { actual_value: 5, rating: null, achievement: 80, score: 80, gap: 1, last_update_at: '2026-11-10T00:00:00Z', data_source: 'MANUAL' },
  ...over,
});

const analytics = {
  filters: { fy: 2026, financialYears: [2026], month: null },
  overview: { active: 3, count: 3, measured: 2, meeting: 1, below: 1, averageAchievement: 80, notMeasured: 1 },
  byDepartment: [{ id: 'd1', name: 'Support', count: 3, measured: 2, meeting: 1, below: 1, averageAchievement: 80 }],
  byOwner: [{ id: 'o1', name: 'Asha Rao', count: 2, measured: 1, meeting: 0, below: 1, averageAchievement: 40 }],
  top: [{ id: 'k1', name: 'Resolution time', department: 'Support', owner: { id: 'o1', name: 'Asha Rao' }, target: 4, actual: 5, gap: 1, unitSymbol: 'h', achievement: 80, periodEnd: '2027-03-31' }],
  attention: [{ id: 'k2', name: 'Uptime', department: 'Support', owner: null, target: 99, actual: null, gap: null, unitSymbol: '%', achievement: null, periodEnd: '2026-11-30' }],
  trend: [{ label: 'Apr 26', measured: 0, averageAchievement: null }, { label: 'Jul 26', measured: 2, averageAchievement: 80 }],
  remarks: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  nav.params = new URLSearchParams();
  auth.user = { id: 'user-1', role: 'HOD' };
  get.mockImplementation(async (url) => {
    if (url === '/kpis') return { data: { items: [row()], total: 1, page: 1, limit: 20 } };
    if (url === '/kpis/analytics') return { data: analytics };
    if (url === '/kpis/kpi-1') return { data: makeDetail() };
    return quietGet(url);
  });
});

describe('KpiRegister', () => {
  it('shows target, actual, achievement, gap, weight, frequency and last update', async () => {
    renderWithQuery(<KpiRegister isAuthority onOpen={() => {}} />);
    expect(await screen.findByText('Resolution time')).toBeInTheDocument();
    expect(screen.getByText('4 h')).toBeInTheDocument();
    expect(screen.getByText('5 h')).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getByText('1 h')).toBeInTheDocument();
    expect(screen.getByText('30%')).toBeInTheDocument();
    expect(screen.getByText('Monthly')).toBeInTheDocument();
    expect(screen.getByText('Support')).toBeInTheDocument();
  });

  it('shows an empty actual as not entered, never as zero', async () => {
    get.mockImplementation(async (url) =>
      url === '/kpis'
        ? { data: { items: [row({ measured: { actual_value: null, rating: null, achievement: null, score: null, gap: null, last_update_at: null, data_source: 'MANUAL' } })], total: 1, page: 1, limit: 20 } }
        : quietGet(url),
    );
    renderWithQuery(<KpiRegister isAuthority onOpen={() => {}} />);
    expect(await screen.findByText('Not entered')).toBeInTheDocument();
    expect(screen.getByText('Not measured')).toBeInTheDocument();
    expect(screen.getByText('Never')).toBeInTheDocument();
  });

  it('sends search, filters and sort to the server', async () => {
    renderWithQuery(<KpiRegister isAuthority onOpen={() => {}} />);
    await screen.findByText('Resolution time');
    await userEvent.type(screen.getByLabelText('Search KPIs'), 'uptime');
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'QUANTITATIVE');
    await userEvent.click(screen.getByRole('button', { name: /^Weight/ }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/kpis', {
        params: expect.objectContaining({ q: 'uptime', mode: 'QUANTITATIVE', sort: 'weight', order: 'asc' }),
      }),
      { timeout: 4000 },
    );
  }, 20000);

  it('opens the KPI behind a row', async () => {
    const onOpen = vi.fn();
    renderWithQuery(<KpiRegister isAuthority onOpen={onOpen} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Resolution time' }));
    expect(onOpen).toHaveBeenCalledWith('k1');
  });
});

describe('KpiAnalyticsView', () => {
  it('shows server counts and keeps unmeasured KPIs out of the headline', async () => {
    renderWithQuery(<KpiAnalyticsView onOpen={() => {}} />);
    expect(await screen.findByText('Active KPIs')).toBeInTheDocument();
    expect(screen.getByText('1 with no value yet')).toBeInTheDocument();
    expect(screen.getByText('of 2 measured')).toBeInTheDocument();
    expect(screen.getAllByText('80%').length).toBeGreaterThan(0);
    expect(screen.getByText('No value')).toBeInTheDocument();
  });

  it('drills from an owner to their profile and from a department to a filter', async () => {
    renderWithQuery(<KpiAnalyticsView onOpen={() => {}} />);
    const owners = await screen.findAllByRole('link', { name: /Asha Rao/ });
    expect(owners[0]).toHaveAttribute('href', '/employees/o1');
    await userEvent.click(screen.getByText('Support', { selector: 'td' }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/kpis/analytics', { params: expect.objectContaining({ department_id: 'd1' }) }),
    );
  });

  it('explains a refused department', async () => {
    get.mockRejectedValue({ response: { status: 403 } });
    renderWithQuery(<KpiAnalyticsView onOpen={() => {}} />);
    expect(await screen.findByText(/outside your department scope/i)).toBeInTheDocument();
  });
});

describe('KpiDetailSheet ownership and history', () => {
  const detail = makeDetail({
    status: 'PUBLISHED',
    gap: 2,
    history: [
      { id: 'h1', action: 'KPI_OWNER_CHANGED', at: '2026-11-01T00:00:00Z', by: { id: 'u', full_name: 'Meera', email: 'm@x.com', role: 'HOD', department_id: null }, before: { owner_user_id: 'a' }, after: { owner_user_id: 'b' } },
      { id: 'h2', action: 'KPI_UPDATED', at: '2026-10-01T00:00:00Z', by: { id: 'u', full_name: 'Meera', email: 'm@x.com', role: 'HOD', department_id: null }, before: { weight: '20' }, after: { weight: 30 } },
    ],
  });

  it('lists the change history with old against new', async () => {
    get.mockImplementation(async (url) => (url === '/kpis/kpi-1' ? { data: detail } : quietGet(url)));
    renderWithQuery(<KpiDetailSheet id="kpi-1" onClose={() => {}} />);
    expect(await screen.findByText('Owner changed')).toBeInTheDocument();
    expect(screen.getByText(/weight: 20 to 30/)).toBeInTheDocument();
    expect(screen.getByText(/Still .*from the target/)).toBeInTheDocument();
  });

  it('offers reassignment to an authority and sends the chosen UUID', async () => {
    get.mockImplementation(async (url, config) => {
      if (url === '/kpis/kpi-1') return { data: detail };
      if (url === '/users') return { data: [{ id: 'uuid-9', fullName: 'Ravi Nair', personnelNumber: 'EMP-9', department: 'Support' }] };
      return quietGet(url);
    });
    patch.mockResolvedValue({ data: {} });
    renderWithQuery(<KpiDetailSheet id="kpi-1" onClose={() => {}} />);
    await userEvent.click(await screen.findByPlaceholderText(/Search to reassign/));
    await userEvent.keyboard('rav');
    await userEvent.click(await screen.findByText('Ravi Nair (EMP-9)'));
    await userEvent.click(screen.getByRole('button', { name: 'Reassign' }));
    expect(patch).toHaveBeenCalledWith('/kpis/kpi-1/owner', { owner_user_id: 'uuid-9' });
  });

  it('does not offer reassignment to an employee', async () => {
    auth.user = { id: 'user-5', role: 'EMPLOYEE' };
    get.mockImplementation(async (url) => (url === '/kpis/kpi-1' ? { data: detail } : quietGet(url)));
    renderWithQuery(<KpiDetailSheet id="kpi-1" onClose={() => {}} />);
    await screen.findByText('Owner changed');
    expect(screen.queryByRole('button', { name: 'Reassign' })).not.toBeInTheDocument();
  });
});
