import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import axiosClient from '@/api/client';
import { renderWithQuery } from '@/test/kpi-fixtures';
import { nav } from '@/test/navigation';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { KpiRegister } from '@/components/kpi/kpi-register';
import { KpiAnalyticsView } from '@/components/kpi/kpi-analytics';
import { FilterBar } from './FilterBar';

vi.mock('next/navigation', async () => (await import('@/test/navigation')).navigationMock);
vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));

const get = vi.mocked(axiosClient.get);

function Harness() {
  const filters = useUrlFilters();
  return (
    <>
      <FilterBar filters={filters} fields={['year', 'month', 'range', 'department', 'employee', 'state', 'priority']} years={[2026, 2025]} />
      <output data-testid="values">{JSON.stringify(filters.values)}</output>
    </>
  );
}
const shown = () => JSON.parse(screen.getByTestId('values').textContent ?? '{}') as Record<string, string>;

beforeEach(() => {
  vi.clearAllMocks();
  nav.params = new URLSearchParams();
  get.mockImplementation(async (url) => {
    if (url === '/departments') return { data: [{ id: 'd1', name: 'Sales' }, { id: 'd2', name: 'Stores' }] };
    if (url === '/users') return { data: [{ id: 'e1', fullName: 'Asha Rao', personnelNumber: 'EMP-1', department: 'Sales' }] };
    if (url === '/kpis') return { data: { items: [], total: 0, page: 1, limit: 20 } };
    if (url === '/kpis/analytics') {
      return { data: { filters: { fy: 2026, financialYears: [2026], month: null }, overview: { active: 0, count: 0, measured: 0, meeting: 0, below: 0, averageAchievement: null, notMeasured: 0 }, byDepartment: [], byOwner: [], top: [], attention: [], trend: [], remarks: [] } };
    }
    return { data: [] };
  });
});

describe('FilterBar and useUrlFilters', () => {
  it('reads the URL, and writes a change back while keeping other parameters', async () => {
    nav.params = new URLSearchParams('tab=analytics&department=d1');
    renderWithQuery(<Harness />);
    expect(shown()).toEqual({ department: 'd1' });
    await userEvent.selectOptions(screen.getByLabelText('Priority'), 'HIGH');
    expect(shown()).toEqual({ department: 'd1', priority: 'HIGH' });
    const url = nav.replace.mock.calls.at(-1)![0] as string;
    expect(url).toContain('tab=analytics');
    expect(url).toContain('priority=HIGH');
  });

  it('drops the employee when the department changes, and lists only that departments people', async () => {
    nav.params = new URLSearchParams('department=d1&employee=e1');
    renderWithQuery(<Harness />);
    await screen.findByRole('option', { name: 'Stores' });
    await userEvent.selectOptions(screen.getByLabelText('Department'), 'd2');
    expect(shown()).toEqual({ department: 'd2' });
    await userEvent.click(screen.getByPlaceholderText('Anyone in the department'));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/users', { params: expect.objectContaining({ department_id: 'd2' }) }),
    );
  });

  it('a custom range replaces the financial year and month, and the reverse', async () => {
    nav.params = new URLSearchParams('fy=2025&month=5');
    renderWithQuery(<Harness />);
    await userEvent.type(screen.getByLabelText('From date'), '2026-05-01');
    await userEvent.type(screen.getByLabelText('To date'), '2026-05-31');
    expect(shown()).toEqual({ from: '2026-05-01', to: '2026-05-31' });
    await userEvent.selectOptions(screen.getByLabelText('Financial year'), '2025');
    expect(shown()).toEqual({ fy: '2025' });
  });

  it('shows what is active in one line and Clear all empties it', async () => {
    nav.params = new URLSearchParams('department=d1&state=overdue&priority=HIGH');
    renderWithQuery(<Harness />);
    expect(await screen.findByText('Sales · Overdue · High')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(shown()).toEqual({});
    expect(nav.replace).toHaveBeenLastCalledWith('/page', { scroll: false });
  });

  it('follows the URL when the user goes back', () => {
    nav.params = new URLSearchParams('priority=LOW');
    const view = renderWithQuery(<Harness />);
    expect(shown()).toEqual({ priority: 'LOW' });
    nav.params = new URLSearchParams('priority=HIGH');
    view.rerender(
      <QueryClientProvider client={view.client}>
        <Harness />
      </QueryClientProvider>,
    );
    expect(shown()).toEqual({ priority: 'HIGH' });
  });
});

describe('the same filters on the KPI register and KPI analytics', () => {
  it('turn a month of a financial year into a date window for the register', async () => {
    nav.params = new URLSearchParams('fy=2026&month=2&department=d1&employee=e1&kpiStatus=PUBLISHED');
    renderWithQuery(<KpiRegister isAuthority onOpen={() => {}} />);
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/kpis', {
        params: expect.objectContaining({
          from: '2027-02-01',
          to: '2027-02-28',
          department_id: 'd1',
          owner_user_id: 'e1',
          status: 'PUBLISHED',
        }),
      }),
    );
  });

  it('send a plain financial year as a year, not a window', async () => {
    nav.params = new URLSearchParams('fy=2025');
    renderWithQuery(<KpiRegister isAuthority onOpen={() => {}} />);
    await waitFor(() => expect(get).toHaveBeenCalledWith('/kpis', { params: expect.objectContaining({ fy: 2025 }) }));
  });

  it('pass department, employee and range to analytics', async () => {
    nav.params = new URLSearchParams('department=d1&employee=e1&from=2026-05-01&to=2026-05-31');
    renderWithQuery(<KpiAnalyticsView onOpen={() => {}} />);
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/kpis/analytics', {
        params: { department_id: 'd1', owner_user_id: 'e1', from: '2026-05-01', to: '2026-05-31' },
      }),
    );
  });
});
