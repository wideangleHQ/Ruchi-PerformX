import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axiosClient from '@/api/client';
import { renderWithQuery } from '@/test/kpi-fixtures';
import { nav } from '@/test/navigation';
import { ManagementAnalytics } from './ManagementAnalytics';
import { NotificationPopup } from './NotificationPopup';

vi.mock('next/navigation', async () => (await import('@/test/navigation')).navigationMock);
vi.mock('@/api/client', () => ({ default: { get: vi.fn(), patch: vi.fn() } }));

const get = vi.mocked(axiosClient.get);

const analytics = {
  filters: { fy: 2026, financialYears: [2026], month: null, window: { start: '2026-04-01T00:00:00.000Z', end: '2027-04-01T00:00:00.000Z' } },
  departments: [{ id: 'd1', name: 'Sales' }],
  overview: { employees: 102, activeEmployees: 100, departments: 16, assigned: 67, completed: 40, pending: 0, overdue: 27, rejected: 0, completionRate: 59.7 },
  departmentTable: [
    { id: 'd1', name: 'Sales', employees: 13, assigned: 5, completed: 2, pending: 0, overdue: 3, rejected: 0, completionRate: 40, kpiCount: 0, kpiAchievement: null },
  ],
  workforce: {
    scorePeriod: { month: 11, year: 2026 },
    scored: 3,
    topPerformers: [{ id: 'e1', name: 'Asha Rao', department: 'Sales', points: 985 }],
    distribution: [{ from: 0, to: 500, count: 2 }, { from: 500, to: 985, count: 1 }],
    trend: [],
    workload: [{ id: 'e2', name: 'Ravi Nair', open: 3, overdue: 3 }],
    participation: { employees: 102, withSelfActions: 74, rate: 72.5 },
  },
  kpi: { active: 0, measured: 0, meeting: 0, below: 0, averageAchievement: null, trend: [], attention: [] },
  execution: {
    monthly: [{ label: 'Jul 26', created: 44, completed: 29, open: 0, overdue: 10, rejected: 0, completedOn: 29 }],
    ageing: [{ label: '1-7 days', count: 0 }],
    priorities: [{ priority: 'HIGH', count: 23 }],
    oldestOverdue: [{ id: 't1', title: 'File GST return', dueDate: '2026-06-01T00:00:00Z', assignee: 'Ravi Nair' }],
  },
  management: {
    pendingApprovals: 2,
    transferRequests: 1,
    escalations: 0,
    outstandingReviews: 0,
    recentActions: [{ id: 'a1', action: 'HANDOVER_CONFIRMED', entity: 'asset_handover', entityId: 'h1', at: '2026-11-20T00:00:00Z', by: { id: 'u', full_name: 'Meera' } }],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  nav.params = new URLSearchParams();
  get.mockImplementation(async (url) => {
    if (url === '/dashboard/analytics') return { data: analytics };
    if (url === '/reports') return { data: [{ type: 'organization', title: 'Organization and departments', description: '' }] };
    if (String(url).startsWith('/reports/')) {
      return { data: { type: 'organization', title: 'Organization', columns: [], rows: [], total: 0, page: 1, limit: 15, summary: [], period: { from: '2026-04-01', to: '2027-03-31' }, filters: [], generatedAt: '2026-11-22T00:00:00Z' } };
    }
    if (url === '/notifications') return { data: { data: [], total: 0, page: 1, limit: 50, hasMore: false } };
    return { data: [] };
  });
});

describe('ManagementAnalytics', () => {
  it('shows server figures, a missing rate as unavailable, and links to the records', async () => {
    renderWithQuery(<ManagementAnalytics />);
    expect(await screen.findByText('102')).toBeInTheDocument();
    expect(screen.getByText('59.7%')).toBeInTheDocument();
    expect(screen.getByText('No KPIs')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Asha Rao/ })).toHaveAttribute('href', '/employees/e1');
    expect(screen.getAllByRole('link', { name: /Ravi Nair/ })[0]).toHaveAttribute('href', '/employees/e2');
    expect(screen.getByRole('link', { name: /File GST return/ })).toHaveAttribute('href', '/tasks/t1');
    expect(screen.getByRole('link', { name: /Meera/ })).toHaveAttribute('href', '/assets');
  });

  it('asks the server for the clicked department and the chosen status', async () => {
    renderWithQuery(<ManagementAnalytics />);
    await userEvent.click(await screen.findByText('Sales', { selector: 'td' }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/dashboard/analytics', { params: expect.objectContaining({ department_id: 'd1' }) }),
    );
    await userEvent.selectOptions(screen.getByLabelText('Task progress'), 'overdue');
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/dashboard/analytics', {
        params: expect.objectContaining({ department_id: 'd1', status: 'overdue' }),
      }),
    );
  });

  it('explains a refused filter', async () => {
    get.mockRejectedValue({ response: { status: 403 } });
    renderWithQuery(<ManagementAnalytics />);
    expect(await screen.findByText(/outside your department scope/i)).toBeInTheDocument();
  });
});

describe('ManagementAnalytics drilldown and shared filters', () => {
  it('opens the actual task list for each count, carrying the window and the filters', async () => {
    nav.params = new URLSearchParams('department=d1&priority=HIGH');
    renderWithQuery(<ManagementAnalytics />);
    await screen.findByText('102');
    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href') ?? '');
    const overdue = hrefs.find((h) => h.startsWith('/tasks?') && h.includes('state=overdue') && !h.includes('department=d1&state') );
    expect(hrefs).toContain('/tasks?type=ALL&priority=HIGH&department=d1&from=2026-04-01&to=2027-03-31');
    expect(hrefs).toContain('/tasks?type=ALL&state=overdue&priority=HIGH&department=d1&from=2026-04-01&to=2027-03-31');
    expect(hrefs).toContain('/tasks?type=ALL&state=open&priority=HIGH&department=d1&from=2026-04-01&to=2027-03-31');
    expect(overdue).toBeDefined();
  });

  it('opens the department table cells as filtered task lists and the employee count as the directory', async () => {
    renderWithQuery(<ManagementAnalytics />);
    await screen.findByText('Sales', { selector: 'td' });
    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href') ?? '');
    expect(hrefs).toContain('/employees?department=d1');
    expect(hrefs.some((h) => h.includes('department=d1') && h.includes('state=overdue'))).toBe(true);
  });

  it('asks the server for every filter at once and writes them to the URL', async () => {
    nav.params = new URLSearchParams('from=2026-05-01&to=2026-05-31&department=d1&employee=e1&state=overdue&priority=HIGH');
    renderWithQuery(<ManagementAnalytics />);
    await screen.findByText('102');
    expect(get).toHaveBeenCalledWith('/dashboard/analytics', {
      params: { from: '2026-05-01', to: '2026-05-31', department_id: 'd1', employee_id: 'e1', status: 'overdue', priority: 'HIGH' },
    });
  });

  it('clearing the department also clears the employee, and Clear all resets the URL', async () => {
    nav.params = new URLSearchParams('department=d1&employee=e1');
    renderWithQuery(<ManagementAnalytics />);
    await screen.findByText('102');
    await userEvent.selectOptions(screen.getByLabelText('Department'), '');
    await waitFor(() => expect(nav.replace).toHaveBeenCalled());
    expect(nav.replace.mock.calls.at(-1)![0]).not.toContain('employee=');
    await userEvent.selectOptions(screen.getByLabelText('Task progress'), 'overdue');
    await userEvent.click(await screen.findByRole('button', { name: 'Clear all' }));
    expect(nav.replace).toHaveBeenLastCalledWith('/page', { scroll: false });
  });
});

describe('NotificationPopup', () => {
  const page = (rows: unknown[]) => ({ data: { data: rows, total: rows.length, page: 1, limit: 50, hasMore: false } });
  const note = (id: string, isRead: boolean) => ({
    id, userId: 'u', type: 'LEAVE_APPROVED', title: `Title ${id}`, message: 'm', isRead, entityType: 'leave', entityId: 'l1', createdAt: '2026-11-20T00:00:00Z',
  });

  it('lists unread notifications with a link to the record, and closes', async () => {
    get.mockResolvedValue(page([note('n1', false), note('n2', true)]));
    renderWithQuery(<NotificationPopup />);
    expect(await screen.findByText('1 unread notification')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Title n1/ })).toHaveAttribute('href', '/leave/l1');
    expect(screen.queryByText('Title n2')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows nothing when everything has been read', async () => {
    get.mockResolvedValue(page([note('n2', true)]));
    renderWithQuery(<NotificationPopup />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
