'use client';

import { EmployeePicker } from '@/components/EmployeePicker';
import { useDepartmentOptions } from '@/components/pickers';
import type { useUrlFilters } from '@/hooks/useUrlFilters';
import {
  MONTH_NAMES,
  MONTH_NUMBERS,
  PRIORITIES,
  TASK_STATES,
  TASK_STATUSES,
  currentFy,
  fyLabel,
  type FilterKey,
} from '@/lib/filters';

type Field = 'year' | 'month' | 'range' | 'department' | 'employee' | 'state' | 'status' | 'priority' | 'kpiStatus';

const control = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-green-500';
const label = (value: string) => value.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/**
 * The one filter bar. A page names the fields it can honour and hands over its
 * `useUrlFilters` result; the bar does the rest: department choices come from
 * the server and are already limited to the caller's scope, the employee list
 * follows the chosen department, changing a parent clears its dependents, and
 * "Clear all" resets everything the page owns.
 *
 * `years` should be the financial years the data actually covers.
 */
export function FilterBar({
  filters,
  fields,
  years,
  statuses,
}: {
  filters: ReturnType<typeof useUrlFilters>;
  fields: Field[];
  years?: number[];
  /** Task statuses by default; a page may narrow or replace the list. */
  statuses?: readonly string[];
}) {
  const { values, set, clear } = filters;
  const departments = useDepartmentOptions();
  const has = (field: Field) => fields.includes(field);
  const custom = Boolean(values.from && values.to);
  const yearOptions = years ?? [currentFy(), currentFy() - 1];

  const summary: string[] = [];
  if (custom) summary.push(`${values.from} to ${values.to}`);
  else {
    if (has('year') && values.fy) summary.push(fyLabel(Number(values.fy)));
    if (values.month) summary.push(MONTH_NAMES[MONTH_NUMBERS.indexOf(Number(values.month))] ?? values.month);
  }
  if (values.department) summary.push(departments.find((d) => d.id === values.department)?.name ?? 'Department');
  if (values.employee) summary.push('One employee');
  if (values.state) summary.push(TASK_STATES.find(([key]) => key === values.state)?.[1] ?? values.state);
  if (values.status) summary.push(label(values.status));
  if (values.priority) summary.push(label(values.priority));
  if (values.kpiStatus) summary.push(label(values.kpiStatus));

  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
        {has('year') ? (
          <select
            aria-label="Financial year"
            className={control}
            value={custom ? 'custom' : (values.fy ?? '')}
            onChange={(event) => set({ fy: event.target.value === 'custom' ? undefined : event.target.value || undefined })}
          >
            <option value="">{fyLabel(currentFy())} (current)</option>
            {yearOptions
              .filter((year) => year !== currentFy())
              .map((year) => (
                <option key={year} value={year}>{fyLabel(year)}</option>
              ))}
            {custom ? <option value="custom">Custom range</option> : null}
          </select>
        ) : null}

        {has('month') ? (
          <select
            aria-label="Month"
            className={control}
            value={values.month ?? ''}
            onChange={(event) => set({ month: event.target.value || undefined })}
          >
            <option value="">Whole year</option>
            {MONTH_NAMES.map((name, index) => (
              <option key={name} value={MONTH_NUMBERS[index]}>{name}</option>
            ))}
          </select>
        ) : null}

        {has('range') ? (
          <div className="flex items-center gap-2 sm:col-span-2">
            <input
              type="date"
              aria-label="From date"
              className={`${control} min-w-0 flex-1`}
              value={values.from ?? ''}
              max={values.to}
              onChange={(event) => set({ from: event.target.value || undefined, ...(event.target.value ? {} : { to: undefined }) })}
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="date"
              aria-label="To date"
              className={`${control} min-w-0 flex-1`}
              value={values.to ?? ''}
              min={values.from}
              onChange={(event) => set({ to: event.target.value || undefined, ...(event.target.value ? {} : { from: undefined }) })}
            />
          </div>
        ) : null}

        {has('department') ? (
          <select
            aria-label="Department"
            className={control}
            value={values.department ?? ''}
            onChange={(event) => set({ department: event.target.value || undefined })}
          >
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </select>
        ) : null}

        {has('employee') ? (
          <EmployeePicker
            key={values.department ?? 'all'}
            value={values.employee ?? ''}
            onChange={(id) => set({ employee: id || undefined })}
            departmentId={values.department}
            pinned={{ id: '', label: values.department ? 'Anyone in the department' : 'Any employee' }}
          />
        ) : null}

        {has('state') ? (
          <select aria-label="Task progress" className={control} value={values.state ?? ''} onChange={(e) => set({ state: e.target.value || undefined })}>
            <option value="">Any progress</option>
            {TASK_STATES.map(([key, name]) => (
              <option key={key} value={key}>{name}</option>
            ))}
          </select>
        ) : null}

        {has('status') ? (
          <select aria-label="Task status" className={control} value={values.status ?? ''} onChange={(e) => set({ status: e.target.value || undefined })}>
            <option value="">Every status</option>
            {(statuses ?? TASK_STATUSES).map((status) => (
              <option key={status} value={status}>{label(status)}</option>
            ))}
          </select>
        ) : null}

        {has('priority') ? (
          <select aria-label="Priority" className={control} value={values.priority ?? ''} onChange={(e) => set({ priority: e.target.value || undefined })}>
            <option value="">Any priority</option>
            {PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>{label(priority)}</option>
            ))}
          </select>
        ) : null}

        {has('kpiStatus') ? (
          <select aria-label="KPI status" className={control} value={values.kpiStatus ?? ''} onChange={(e) => set({ kpiStatus: e.target.value || undefined })}>
            <option value="">Every KPI status</option>
            {['DRAFT', 'PENDING_APPROVAL', 'PUBLISHED', 'DELETED'].map((status) => (
              <option key={status} value={status}>{label(status)}</option>
            ))}
          </select>
        ) : null}
      </div>

      {summary.length > 0 ? (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
          <span>{summary.join(' · ')}</span>
          <button type="button" onClick={clear} className="font-medium text-green-700 hover:underline">
            Clear all
          </button>
        </p>
      ) : null}
    </div>
  );
}

export type { Field as FilterField, FilterKey };
