/**
 * Filter vocabulary shared by every dashboard, register and list. One set of
 * URL parameter names, one financial-year convention (1 April to 31 March,
 * named by the year it starts in, so 2026 is FY 2026-27), one way of turning a
 * filter into a date window. The server applies the same boundaries.
 */

export const FILTER_KEYS = [
  'fy',
  'month',
  'from',
  'to',
  'department',
  'departments',
  'employee',
  'state',
  'status',
  'priority',
  'kpiStatus',
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type FilterValues = Partial<Record<FilterKey, string>>;

/** Picking a parent clears whatever only made sense under the old one. */
export const FILTER_DEPENDENTS: Partial<Record<FilterKey, FilterKey[]>> = {
  department: ['employee', 'departments'],
  fy: ['month', 'from', 'to'],
  month: ['from', 'to'],
  from: ['fy', 'month'],
  to: ['fy', 'month'],
};

export const MONTH_NAMES = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];
export const MONTH_NUMBERS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3];

export const TASK_STATES = [
  ['completed', 'Completed'],
  ['open', 'Pending'],
  ['overdue', 'Overdue'],
] as const;

export const TASK_STATUSES = [
  'CREATED', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'PENDING', 'REVIEWED', 'CLOSED', 'HOD_VERIFIED_PENDING', 'HOD_VERIFIED',
] as const;

export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

export const fyLabel = (year: number) => `FY ${year}-${String(year + 1).slice(2)}`;

export function currentFy(now = new Date()): number {
  return now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}

const iso = (date: Date) => date.toISOString().slice(0, 10);

/**
 * The inclusive date window a set of filters means: a custom range if both
 * ends are given, else one month of the financial year, else the whole year.
 * `fy` falls back to the current financial year, which is also what the
 * server does, so a link built here counts the same tasks the dashboard did.
 */
export function windowOf(f: { fy?: string; month?: string; from?: string; to?: string }): { from: string; to: string } {
  if (f.from && f.to) return { from: f.from, to: f.to };
  const fy = f.fy ? Number(f.fy) : currentFy();
  if (f.month) {
    const month = Number(f.month);
    const year = month >= 4 ? fy : fy + 1;
    return { from: iso(new Date(Date.UTC(year, month - 1, 1))), to: iso(new Date(Date.UTC(year, month, 0))) };
  }
  return { from: `${fy}-04-01`, to: `${fy + 1}-03-31` };
}

/** `YYYY-MM-DD` plus one day, because the task API takes an exclusive upper bound. */
export const dayAfter = (value: string) => iso(new Date(new Date(`${value}T00:00:00.000Z`).getTime() + 86_400_000));

/** A link to the task list showing exactly these tasks. Empty values are left out. */
export function taskListHref(f: Omit<FilterValues, 'departments'> & { type?: string; departments?: string[] }): string {
  const params = new URLSearchParams({ type: f.type ?? 'ALL' });
  if (f.departments?.length && !f.department) params.set('departments', f.departments.join(','));
  for (const key of ['state', 'status', 'priority', 'department', 'employee', 'from', 'to'] as const) {
    if (f[key]) params.set(key, f[key] as string);
  }
  return `/tasks?${params.toString()}`;
}

/** A link to the KPI register, optionally on its analytics tab, with the filters carried over. */
export function kpiHref(f: FilterValues & { tab?: string }): string {
  const params = new URLSearchParams();
  if (f.tab) params.set('tab', f.tab);
  for (const key of ['fy', 'month', 'from', 'to', 'department', 'employee', 'kpiStatus'] as const) {
    if (f[key]) params.set(key, f[key] as string);
  }
  const text = params.toString();
  return text ? `/kpis?${text}` : '/kpis';
}
