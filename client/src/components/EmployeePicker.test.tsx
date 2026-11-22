import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import axiosClient from '@/api/client';
import { EmployeePicker } from './EmployeePicker';

vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }));

const staff = [
  { id: 'uuid-1', username: 'asha', fullName: 'Asha Rao', role: 'EMPLOYEE', personnelNumber: 'EMP-1', department: 'Sales' },
  { id: 'uuid-2', username: 'ravi', fullName: 'Ravi Nair', role: 'EMPLOYEE', personnelNumber: 'EMP-2', department: 'Stores' },
] as never[];

function show(props: Partial<React.ComponentProps<typeof EmployeePicker>>) {
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EmployeePicker value="" onChange={onChange} {...props} />
    </QueryClientProvider>,
  );
  return onChange;
}

describe('EmployeePicker with a scoped list', () => {
  it('finds by employee code locally and returns the UUID without calling the API', async () => {
    const onChange = show({ options: staff });
    await userEvent.click(screen.getByRole('textbox'));
    await userEvent.keyboard('EMP-2');
    await userEvent.click(await screen.findByText('Ravi Nair (EMP-2)'));
    expect(onChange).toHaveBeenCalledWith('uuid-2', expect.objectContaining({ fullName: 'Ravi Nair' }));
    expect(axiosClient.get).not.toHaveBeenCalled();
  });

  it('hides excluded people and says so when nothing matches', async () => {
    show({ options: staff, excludeIds: ['uuid-1'] });
    await userEvent.click(screen.getByRole('textbox'));
    await userEvent.keyboard('asha');
    expect(await screen.findByText('No employee found')).toBeInTheDocument();
  });
});
