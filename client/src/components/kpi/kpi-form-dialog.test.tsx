import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import axiosClient from '@/api/client';
import { people } from '@/test/kpi-fixtures';
import { KpiFormDialog, parseRatingScores } from './kpi-form-dialog';

vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));

const get = vi.mocked(axiosClient.get);

beforeEach(() => {
  vi.clearAllMocks();
  get.mockImplementation(async (url) => {
    if (url === '/users') return { data: people };
    if (String(url).startsWith('/kpis/allocation/')) {
      return {
        data: { user_id: 'user-1', permitted: 100, allocated: 30, remaining: 70, kpis: [] },
      };
    }
    return { data: [] };
  });
});

function open(canAssign: boolean, onSubmit = vi.fn().mockResolvedValue(undefined)) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <KpiFormDialog
        open
        onClose={() => {}}
        onSubmit={onSubmit}
        isPending={false}
        error={null}
        selfId="user-1"
        canAssign={canAssign}
      />
    </QueryClientProvider>,
  );
  return onSubmit;
}

describe('KpiFormDialog', () => {
  it('lets an employee define only their own KPI and submits it for approval', async () => {
    const onSubmit = open(false);
    expect(screen.getByRole('heading', { name: 'Define your KPI' })).toBeInTheDocument();
    expect(screen.queryByText('Whose outcome is this?')).not.toBeInTheDocument();

    await userEvent.type(screen.getByPlaceholderText('Monthly Sales Revenue'), 'Close tickets');
    await userEvent.click(screen.getByRole('button', { name: 'Submit for approval' }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Close tickets', scope: 'INDIVIDUAL' }),
    );
    expect(onSubmit.mock.calls[0][0].save_as_draft).toBeUndefined();
  });

  it('saves a draft with save_as_draft set', async () => {
    const onSubmit = open(false);
    await userEvent.type(screen.getByPlaceholderText('Monthly Sales Revenue'), 'Draft KPI');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ save_as_draft: true }));
  });

  it('has no weight input for an individual KPI and sends none', async () => {
    const onSubmit = open(false);
    expect(screen.queryByText(/Weight of this KPI/)).not.toBeInTheDocument();
    expect(screen.getByText(/Set automatically across/)).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText('Monthly Sales Revenue'), 'Close tickets');
    await userEvent.click(screen.getByRole('button', { name: 'Submit for approval' }));
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('weight');
    expect(get.mock.calls.some(([url]) => String(url).startsWith('/kpis/allocation/'))).toBe(false);
  });

  it('lets an authority assign to someone else and publishes', async () => {
    const onSubmit = open(true);
    expect(screen.getByText('Whose outcome is this?')).toBeInTheDocument();
    expect(screen.getByText('Owner *')).toBeInTheDocument();
    await userEvent.type(screen.getByPlaceholderText('Monthly Sales Revenue'), 'Team KPI');
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });

  it('searches employees by code and submits the chosen UUID, not the label', async () => {
    const onSubmit = open(true);
    get.mockImplementation(async (url, config) => {
      if (url === '/users') {
        const q = (config?.params as { q?: string })?.q;
        return {
          data: q === 'EMP-7'
            ? [{ id: 'uuid-7', fullName: 'Asha Rao', personnelNumber: 'EMP-7', department: 'Sales', reportingToName: 'Meera' }]
            : [],
        };
      }
      if (url === '/users/uuid-7') return { data: { id: 'uuid-7', fullName: 'Asha Rao' } };
      return { data: { user_id: 'x', permitted: 100, allocated: 0, remaining: 100, kpis: [] } };
    });
    await userEvent.click(screen.getByPlaceholderText('Myself'));
    await userEvent.keyboard('EMP-7');
    const option = await screen.findByText('Asha Rao (EMP-7)');
    expect(screen.getByText('Sales - Reports to Meera')).toBeInTheDocument();
    await userEvent.click(option);
    await userEvent.type(screen.getByPlaceholderText('Monthly Sales Revenue'), 'Team KPI');
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ owner_user_id: 'uuid-7' }));
  });

  it('waits for a pause before searching, one request for one burst of typing', async () => {
    open(true);
    await userEvent.click(screen.getByPlaceholderText('Myself'));
    get.mockClear();
    await userEvent.keyboard('asha');
    await waitFor(() => expect(get.mock.calls.filter(([url]) => url === '/users')).toHaveLength(1));
  });
});

describe('parseRatingScores', () => {
  it.each([
    ['100', /Enter 2 to 10 scores.*entered 1/],
    ['', /entered 0/],
    ['0 40 abc 100', /"abc" is not a number/],
    ['1,2,3,4,5,6,7,8,9,10,11', /entered 11/],
  ])('refuses %j and says why', (text, message) => {
    expect(parseRatingScores(text).error).toMatch(message);
  });

  it('accepts commas, semicolons or spaces and counts the scale', () => {
    expect(parseRatingScores('0; 50 100')).toEqual({ scores: [0, 50, 100], error: null });
  });
});

describe('rating rubric in the form', () => {
  it('shows the problem under the field and never calls the server with a one point scale', async () => {
    const onSubmit = open(false);
    const measured = screen.getAllByRole('combobox').find((el) => el.querySelector('option[value="RATING"]'))!;
    await userEvent.selectOptions(measured, 'RATING');
    const field = screen.getByPlaceholderText('0, 40, 70, 90, 100');
    await userEvent.clear(field);
    await userEvent.type(field, '100');
    await userEvent.click(screen.getByRole('button', { name: 'Submit for approval' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/entered 1/);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
