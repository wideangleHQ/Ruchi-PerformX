import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axiosClient from '@/api/client';
import { renderWithQuery } from '@/test/kpi-fixtures';
import { nav } from '@/test/navigation';
import { ReportsPanel } from './ReportsPanel';
import { AuditList, RecordHistory } from '@/components/audit/AuditList';

vi.mock('next/navigation', async () => (await import('@/test/navigation')).navigationMock);
vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));

const get = vi.mocked(axiosClient.get);

const page = {
  type: 'employees',
  title: 'Employee performance',
  columns: [
    { key: 'employee', label: 'Employee', kind: 'text' },
    { key: 'assigned', label: 'Tasks assigned', kind: 'number' },
    { key: 'rate', label: 'Completion', kind: 'percent' },
  ],
  rows: [
    { employee: 'Asha Rao', assigned: 4, rate: 75 },
    { employee: 'Ravi Nair', assigned: 0, rate: null },
  ],
  total: 2,
  page: 1,
  limit: 15,
  summary: [{ label: 'Employees', value: 2 }, { label: 'Average', value: null }],
  period: { from: '2026-04-01', to: '2027-03-31' },
  filters: [],
  generatedAt: '2026-11-22T00:00:00Z',
};

const entry = (over = {}) => ({
  id: 'a1', action: 'KPI_REVISED', module: 'KPI', entity: 'kpi', entityId: 'k1', at: '2026-11-01T10:00:00Z',
  actor: { id: 'u', name: 'Meera', role: 'HOD', department: 'Sales' },
  description: 'Target revised', reason: 'Market moved', source: null,
  before: { target: 10, weight: 20 }, after: { target: 12, weight: 20 },
  ...over,
});

/** The report list arrives from the server, so wait for the option before choosing it. */
async function choose(value: string, name: string) {
  await screen.findByRole('option', { name });
  await userEvent.selectOptions(screen.getByLabelText('Report'), value);
}

beforeEach(() => {
  vi.clearAllMocks();
  nav.params = new URLSearchParams();
  get.mockImplementation(async (url) => {
    if (url === '/reports') return { data: [{ type: 'employees', title: 'Employee performance', description: '' }, { type: 'audit', title: 'Audit activity', description: '' }] };
    if (String(url).startsWith('/reports/employees/export')) {
      return { data: new Blob(['x']), headers: { 'content-disposition': 'attachment; filename="ruchi-employees-20261122.xlsx"' } };
    }
    if (url === '/reports/employees') return { data: page };
    if (String(url).startsWith('/reports/')) return { data: { ...page, type: 'organization', rows: [], total: 0 } };
    if (url === '/audit/actions') return { data: ['KPI_REVISED'] };
    if (url === '/audit') return { data: { data: [entry()], total: 1, page: 1, limit: 15, hasMore: false } };
    return { data: [] };
  });
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

describe('ReportsPanel', () => {
  it('previews server rows with the shared filters, and a missing value is a dash, not a zero', async () => {
    nav.params = new URLSearchParams('fy=2026&month=5&department=d1&employee=e1&state=overdue&priority=HIGH');
    renderWithQuery(<ReportsPanel />);
    await choose('employees', 'Employee performance');
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByText('Not available')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/reports/employees', {
      params: expect.objectContaining({ fy: 2026, month: 5, department_id: 'd1', employee_id: 'e1', state: 'overdue', priority: 'HIGH', page: 1 }),
    });
    expect(screen.getAllByText('-').length).toBeGreaterThan(0);
  });

  it('asks for the file with the same filters and no paging, and says it is recorded', async () => {
    nav.params = new URLSearchParams('department=d1');
    renderWithQuery(<ReportsPanel />);
    await choose('employees', 'Employee performance');
    await screen.findByText('Asha Rao');
    await userEvent.click(screen.getByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ruchi-employees-20261122.xlsx'));
    const call = get.mock.calls.find(([url]) => String(url).includes('/export'))!;
    expect(call[1]).toMatchObject({ params: { department_id: 'd1', format: 'xlsx' }, responseType: 'blob' });
    expect(screen.getByRole('status')).toHaveTextContent('audit trail');
  });

  it('shows a refusal from the server as a sentence', async () => {
    const original = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => {
      if (String(url).includes('/export')) {
        const blob = new Blob([JSON.stringify({ message: 'Outside your department scope' })]);
        throw { response: { status: 403, data: blob } };
      }
      return original(url, config);
    });
    renderWithQuery(<ReportsPanel />);
    await choose('employees', 'Employee performance');
    await screen.findByText('Asha Rao');
    await userEvent.click(screen.getByRole('button', { name: /PDF/ }));
    expect(await screen.findByText('Outside your department scope')).toBeInTheDocument();
  });

  it('shows an empty state, and shows the audit log for the audit report', async () => {
    const original = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) =>
      url === '/reports/employees' ? { data: { ...page, rows: [], total: 0 } } : original(url, config),
    );
    renderWithQuery(<ReportsPanel />);
    await choose('employees', 'Employee performance');
    expect(await screen.findByText('No records match these filters.')).toBeInTheDocument();
    await choose('audit', 'Audit activity');
    expect(await screen.findByText('Meera')).toBeInTheDocument();
  });
});

describe('AuditList', () => {
  it('shows who, what and why, and the old value beside the new one on request', async () => {
    renderWithQuery(<AuditList searchable />);
    expect(await screen.findByText('Meera')).toBeInTheDocument();
    expect(screen.getByText('Reason: Market moved')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show changes' }));
    const row = screen.getByText('target').closest('tr')!;
    expect(row).toHaveTextContent('10');
    expect(row).toHaveTextContent('12');
  });

  it('sends its filters to the server, with the search debounced', async () => {
    renderWithQuery(<AuditList searchable fixed={{ department_id: 'd1' }} />);
    await screen.findByText('Meera');
    await userEvent.type(screen.getByLabelText('Search the audit log'), 'asha');
    await userEvent.selectOptions(screen.getByLabelText('Module'), 'KPI');
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/audit', { params: expect.objectContaining({ department_id: 'd1', q: 'asha', module: 'KPI', order: 'desc', page: 1 }) }),
    { timeout: 3000 });
  });

  it('says so when nothing was recorded', async () => {
    get.mockImplementation(async () => ({ data: { data: [], total: 0, page: 1, limit: 15, hasMore: false } }));
    renderWithQuery(<AuditList />);
    expect(await screen.findByText('No recorded changes for these filters.')).toBeInTheDocument();
  });
});

describe('RecordHistory', () => {
  it('asks for one record and shows its history', async () => {
    renderWithQuery(<RecordHistory entity="leave" entityId="l1" />);
    expect(await screen.findByText('Change history')).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith('/audit', { params: expect.objectContaining({ entity: 'leave', entity_id: 'l1' }) });
  });

  it('renders nothing for a record with no visible history', async () => {
    get.mockImplementation(async () => ({ data: { data: [], total: 0, page: 1, limit: 1, hasMore: false } }));
    const { container } = renderWithQuery(<RecordHistory entity="leave" entityId="l1" />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
