import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axiosClient from '@/api/client';
import { makeAllocation, renderWithQuery } from '@/test/kpi-fixtures';
import { KpiWeightsPanel } from './kpi-weights-panel';

vi.mock('@/api/client', () => ({
  default: { get: vi.fn(), put: vi.fn() },
}));

const get = vi.mocked(axiosClient.get);
const put = vi.mocked(axiosClient.put);

const props = { ownerId: 'emp-1', periodStart: '2026-10-01', periodEnd: '2026-10-31' };

beforeEach(() => {
  vi.clearAllMocks();
  get.mockResolvedValue({ data: makeAllocation() });
});

describe('KpiWeightsPanel', () => {
  it('shows an employee their weights and a total, with nothing to edit', async () => {
    renderWithQuery(<KpiWeightsPanel {...props} canManage={false} />);
    expect(await screen.findByText('Monthly sales')).toBeInTheDocument();
    expect(screen.getAllByText('50%')).toHaveLength(2);
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit weights' })).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  });

  it('saves a valid distribution as one PUT and shows the total as it changes', async () => {
    put.mockResolvedValue({ data: makeAllocation() });
    renderWithQuery(<KpiWeightsPanel {...props} canManage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit weights' }));

    const first = screen.getByLabelText('Weightage of Monthly sales');
    await userEvent.clear(first);
    await userEvent.type(first, '70');
    expect(screen.getByText('120%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('total exactly 100%');

    const second = screen.getByLabelText('Weightage of Collections');
    await userEvent.clear(second);
    await userEvent.type(second, '30');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith('/kpis/weights/emp-1', {
      period_start: '2026-10-01',
      period_end: '2026-10-31',
      weights: [
        { kpi_id: 'kpi-1', weight: 70 },
        { kpi_id: 'kpi-2', weight: 30 },
      ],
    });
  });

  it('blocks a negative weight and leaves Cancel to discard the edit', async () => {
    renderWithQuery(<KpiWeightsPanel {...props} canManage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit weights' }));
    const first = screen.getByLabelText('Weightage of Monthly sales');
    await userEvent.clear(first);
    await userEvent.type(first, '-10');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(put).not.toHaveBeenCalled();
  });

  it("keeps the editor open and shows the server's refusal", async () => {
    put.mockRejectedValue({ response: { data: { message: 'That is outside your department' } } });
    renderWithQuery(<KpiWeightsPanel {...props} canManage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit weights' }));
    const first = screen.getByLabelText('Weightage of Monthly sales');
    await userEvent.clear(first);
    await userEvent.type(first, '60');
    const second = screen.getByLabelText('Weightage of Collections');
    await userEvent.clear(second);
    await userEvent.type(second, '40');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That is outside your department')).toBeInTheDocument();
    expect(screen.getByLabelText('Weightage of Monthly sales')).toBeInTheDocument();
  });

  it('tells the reader a customized set that no longer totals 100 waits for a manager', async () => {
    get.mockResolvedValue({
      data: makeAllocation({ total: 90, customized: true, needs_review: true }),
    });
    renderWithQuery(<KpiWeightsPanel {...props} canManage={false} />);
    expect(await screen.findByText(/waits for a manager/)).toBeInTheDocument();
  });
});
