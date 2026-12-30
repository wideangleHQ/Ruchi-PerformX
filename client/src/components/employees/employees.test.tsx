import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axiosClient from '@/api/client';
import { renderWithQuery } from '@/test/kpi-fixtures';
import { EmployeesClient } from './employees-client';
import { ProfileView } from './profile-view';

vi.mock('@/api/client', () => ({ default: { get: vi.fn(), patch: vi.fn() } }));

const auth = vi.hoisted(() => ({ user: { id: 'u1', role: 'MD' } as { id: string; role: string } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: auth.user }) }));

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace }),
  usePathname: () => '/employees',
  useSearchParams: () => nav.params,
}));

const get = vi.mocked(axiosClient.get);
const patch = vi.mocked(axiosClient.patch);

const row = {
  id: 'e1',
  fullName: 'Asha Rao',
  username: 'asha',
  personnelNumber: 'EMP-7',
  role: 'EMPLOYEE',
  isActive: true,
  joinedOn: null,
  department: { id: 'd1', name: 'Sales' },
  canResetPassword: true,
};

const overview = {
  id: 'e1',
  fullName: 'Asha Rao',
  username: 'asha',
  email: 'asha@x.com',
  mobileNumber: null,
  personnelNumber: 'EMP-7',
  role: 'EMPLOYEE',
  isActive: true,
  joinedOn: null,
  createdAt: '2026-01-01T00:00:00Z',
  department: { id: 'd1', name: 'Sales' },
  reportingTo: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.user = { id: 'u1', role: 'MD' };
  nav.params = new URLSearchParams();
  get.mockImplementation(async (url) => {
    if (url === '/employees/summary') {
      return { data: { total: 40, active: 36, inactive: 4, departments: 7, withPerformance: 12 } };
    }
    if (url === '/employees') return { data: { data: [row], total: 1, page: 1, limit: 20, hasMore: false } };
    return { data: [] };
  });
});

describe('EmployeesClient', () => {
  it('shows server numbers and the directory', async () => {
    renderWithQuery(<EmployeesClient />);
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(await screen.findByText('40')).toBeInTheDocument();
    expect(screen.getByText('4 inactive')).toBeInTheDocument();
    expect(screen.getByText('EMP-7')).toBeInTheDocument();
  });

  it('sends the URL filters to the server rather than filtering locally', async () => {
    nav.params = new URLSearchParams('q=asha&role=HOD&active=true&page=2&sort=department&order=desc');
    renderWithQuery(<EmployeesClient />);
    await screen.findByText('Asha Rao');
    expect(get).toHaveBeenCalledWith('/employees', {
      params: expect.objectContaining({ q: 'asha', role: 'HOD', active: 'true', page: 2, sort: 'department', order: 'desc' }),
    });
  });

  it('writes a search into the URL after a pause', async () => {
    renderWithQuery(<EmployeesClient />);
    await userEvent.type(await screen.findByLabelText('Search employees'), 'EMP-7');
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(expect.stringContaining('q=EMP-7'), { scroll: false }));
  });

  it('links to the profile and remembers the filters for the way back', async () => {
    nav.params = new URLSearchParams('q=asha');
    renderWithQuery(<EmployeesClient />);
    const link = (await screen.findByText('Asha Rao')).closest('a');
    expect(link).toHaveAttribute('href', `/employees/e1?from=${encodeURIComponent('q=asha')}`);
  });

  it('turns an employee away and asks the server for nothing', async () => {
    auth.user = { id: 'u2', role: 'EMPLOYEE' };
    renderWithQuery(<EmployeesClient />);
    expect(await screen.findByText(/directory is for/i)).toBeInTheDocument();
    expect(get).not.toHaveBeenCalledWith('/employees', expect.anything());
  });

  it('says so when the server fails', async () => {
    get.mockImplementation(async (url) => {
      if (url === '/employees') throw new Error('500');
      if (url === '/employees/summary') return { data: { total: 1, active: 1, inactive: 0, departments: 1, withPerformance: 0 } };
      return { data: [] };
    });
    renderWithQuery(<EmployeesClient />);
    expect(await screen.findByText(/directory could not be loaded/i)).toBeInTheDocument();
  });
});

describe('ProfileView', () => {
  const profile = (over: Record<string, unknown> = {}) => ({
    overview,
    performanceRestricted: false,
    period: { month: 11, year: 2026 },
    scores: {
      at: { score: 82.5, status: 'CALCULATED', isNormalized: false, components: {} },
      ps: { ps_score: 0, counted_weight: 0, declared_weight: 0, kpis: [] },
    },
    tasks: { total: 10, completed: 6, pending: 2, overdue: 1, rejected: 1, completionRate: 66.7, onTimeRate: null, avgDaysToComplete: null, sampleSize: 0 },
    recentTasks: [],
    selfActions: { counts: {}, recent: [] },
    history: [],
    ...over,
  });

  it('shows measured values and marks the unmeasured ones unavailable, not zero', async () => {
    get.mockResolvedValue({ data: profile() });
    renderWithQuery(<ProfileView id="e1" />);
    expect(await screen.findByText('82.5')).toBeInTheDocument();
    expect(screen.getByText('66.7%')).toBeInTheDocument();
    // PS has no KPIs, on-time and speed have no completed sample
    expect(screen.getAllByText('Not available')).toHaveLength(3);
    expect(screen.getByText('No KPI covers this month.')).toBeInTheDocument();
    expect(screen.getByText('No monthly scores have been stored for this period.')).toBeInTheDocument();
  });

  it('asks for the own profile with me, and never shows credentials', async () => {
    get.mockResolvedValue({ data: profile() });
    renderWithQuery(<ProfileView id="me" />);
    await screen.findByText('Asha Rao');
    expect(get).toHaveBeenCalledWith('/employees/me', expect.anything());
    expect(document.body.textContent).not.toMatch(/password|token/i);
  });

  it('explains a 403 instead of showing a blank page', async () => {
    get.mockRejectedValue({ response: { status: 403 } });
    renderWithQuery(<ProfileView id="other" backHref="/employees" />);
    expect(await screen.findByText('You do not have access to this profile.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back/i })).toHaveAttribute('href', '/employees');
  });

  it('withholds performance when the server says the caller may not see it', async () => {
    get.mockResolvedValue({ data: { overview, performanceRestricted: true } });
    renderWithQuery(<ProfileView id="e1" />);
    expect(await screen.findByText(/not available to your role/i)).toBeInTheDocument();
    expect(screen.queryByText('AT score')).not.toBeInTheDocument();
  });
});

describe('Change Password in the directory', () => {
  const openDialog = async () => {
    renderWithQuery(<EmployeesClient />);
    await userEvent.click(await screen.findByRole('button', { name: 'Change password of Asha Rao' }));
  };
  const type = async (first: string, second = first) => {
    await userEvent.type(screen.getByLabelText('New password'), first);
    await userEvent.type(screen.getByLabelText('Confirm new password'), second);
    await userEvent.click(screen.getByRole('button', { name: 'Update password' }));
  };

  it.each(['MD', 'EA'])('is offered to %s', async (role) => {
    auth.user = { id: 'u1', role };
    renderWithQuery(<EmployeesClient />);
    expect(await screen.findByRole('button', { name: 'Change password of Asha Rao' })).toBeInTheDocument();
  });

  it.each(['HOD', 'PA'])('is not offered to %s, even if a row said it could be', async (role) => {
    auth.user = { id: 'u1', role };
    renderWithQuery(<EmployeesClient />);
    await screen.findByText('Asha Rao');
    expect(screen.queryByRole('button', { name: /Change password of/ })).not.toBeInTheDocument();
  });

  it('refuses a weak or mismatched password without calling the server', async () => {
    await openDialog();
    await type('weak');
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('at least 8 characters');
    await userEvent.clear(screen.getByLabelText('New password'));
    await userEvent.clear(screen.getByLabelText('Confirm new password'));
    await type('Fresh-Passw0rd!', 'Other-Passw0rd!');
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
    expect(patch).not.toHaveBeenCalled();
  });

  it('shows and hides the password, sends it once, then drops it', async () => {
    patch.mockResolvedValue({ data: { message: 'Password updated. The employee has to sign in again.' } });
    await openDialog();
    expect(screen.getByLabelText('New password')).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByLabelText('Show password'));
    expect(screen.getByLabelText('New password')).toHaveAttribute('type', 'text');
    await type('Fresh-Passw0rd!');
    expect(await screen.findByRole('status')).toHaveTextContent('Password updated');
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith('/users/e1/admin-reset-password', {
      newPassword: 'Fresh-Passw0rd!',
      confirmPassword: 'Fresh-Passw0rd!',
    });
    expect(screen.queryByDisplayValue('Fresh-Passw0rd!')).not.toBeInTheDocument();
  });

  it('keeps the dialog open with the server refusal, and Cancel discards it', async () => {
    patch.mockRejectedValue({ response: { data: { message: 'You cannot reset the password of this account' } } });
    await openDialog();
    await type('Fresh-Passw0rd!');
    expect(await screen.findByText('You cannot reset the password of this account')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Change password of Asha Rao' }));
    expect(screen.getByLabelText('New password')).toHaveValue('');
  });
});
