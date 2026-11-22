'use client';

import { useEffect, useState } from 'react';
import { Search, Target } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { KpiMode, KpiStatus, KpiFilters } from '@/api/kpi';
import { useApproveKpi, useKpis } from '@/hooks/useKpi';
import { FilterBar } from '@/components/filters/FilterBar';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { windowOf } from '@/lib/filters';
import {
  MODE_LABELS,
  formatNumber,
  formatPercent,
  formatValue,
  statusLabel,
  statusTone,
} from '@/components/kpi/display';

const PAGE_SIZE = 20;
const PERIODS = { MONTHLY: 'Monthly', QUARTERLY: 'Quarterly', ANNUAL: 'Annual' } as const;

type Sort = NonNullable<KpiFilters['sort']>;

const date = (value: string | null) =>
  value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null;

function errorMessage(error: unknown) {
  const message = (error as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
  return Array.isArray(message) ? message[0] : message || 'Something went wrong';
}

/**
 * The KPI register: every KPI the caller may see, one row each, with target,
 * actual, achievement, gap, weight, frequency, period and when somebody last
 * entered a value. Search, filters, sort and paging are all done by
 * `GET /kpis`; nothing here narrows the list on its own.
 *
 * Achievement and gap come from the server's `measure`, so a lower-is-better
 * KPI reads correctly. An empty actual shows "Not entered", never 0.
 */
export function KpiRegister({
  view,
  isAuthority,
  userId,
  onOpen,
}: {
  view?: 'own' | 'others';
  isAuthority: boolean;
  userId?: string;
  onOpen: (id: string) => void;
}) {
  const shared = useUrlFilters(['fy', 'month', 'from', 'to', 'department', 'employee', 'kpiStatus']);
  const { values } = shared;
  const [extra, setExtra] = useState<Pick<KpiFilters, 'q' | 'mode' | 'sort' | 'order'>>({ sort: 'period', order: 'desc' });
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const approve = useApproveKpi();

  // A month of a financial year is a date window on the server; a bare year stays a year.
  const window = values.month || (values.from && values.to) ? windowOf(values) : null;
  const filters: KpiFilters = {
    ...extra,
    ...(window ? { from: window.from, to: window.to } : values.fy ? { fy: Number(values.fy) } : {}),
    ...(values.department ? { department_id: values.department } : {}),
    ...(values.employee ? { owner_user_id: values.employee } : {}),
    ...(values.kpiStatus ? { status: values.kpiStatus as KpiStatus } : {}),
  };

  const { data, isLoading, isError, isPlaceholderData } = useKpis({
    ...filters,
    ...(view ? { view } : {}),
    page,
    limit: PAGE_SIZE,
  });
  // Any filter change goes back to page one, whichever control made it.
  const signature = JSON.stringify(filters);
  useEffect(() => setPage(1), [signature]);
  const set = (patch: Partial<typeof extra>) => setExtra((current) => ({ ...current, ...patch }));
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => set({ q: search.trim() || undefined }), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const sortBy = (sort: Sort) =>
    set({ sort, order: extra.sort === sort && extra.order === 'asc' ? 'desc' : 'asc' });
  const arrow = (sort: Sort) => (extra.sort === sort ? (extra.order === 'asc' ? ' ↑' : ' ↓') : '');
  const select = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm';

  return (
    <section className="rounded-2xl border border-slate-200 bg-white">
      <div className="space-y-3 border-b border-slate-100 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative lg:col-span-2">
            <Search size={15} className="absolute left-3 top-2.5 text-slate-400" />
            <input
              aria-label="Search KPIs"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="KPI name or description"
              className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm outline-none focus:border-green-500"
            />
          </div>
          <select aria-label="Category" className={select} value={extra.mode ?? ''} onChange={(e) => set({ mode: (e.target.value || undefined) as KpiMode | undefined })}>
            <option value="">Every type</option>
            {(Object.keys(MODE_LABELS) as KpiMode[]).map((mode) => (
              <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>
            ))}
          </select>
        </div>
        <FilterBar filters={shared} fields={['year', 'month', 'range', 'department', 'employee', 'kpiStatus']} />
      </div>

      {error ? <p className="mx-4 mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}

      {isError ? (
        <p className="p-6 text-sm text-red-600">The KPI register could not be loaded.</p>
      ) : isLoading ? (
        <p className="p-6 text-sm text-slate-500">Loading KPIs...</p>
      ) : !data || data.items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-10 text-center">
          <Target size={28} className="text-slate-300" />
          <p className="text-sm text-slate-500">No KPIs match these filters.</p>
        </div>
      ) : (
        <div className={`overflow-x-auto ${isPlaceholderData ? 'opacity-60' : ''}`}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
                <th className="px-4 py-3"><button type="button" onClick={() => sortBy('name')}>KPI{arrow('name')}</button></th>
                <th className="px-4 py-3">Owner</th>
                <th className="px-4 py-3">Department</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">Actual</th>
                <th className="px-4 py-3">Achieved</th>
                <th className="px-4 py-3">Gap</th>
                <th className="px-4 py-3"><button type="button" onClick={() => sortBy('weight')}>Weight{arrow('weight')}</button></th>
                <th className="px-4 py-3"><button type="button" onClick={() => sortBy('period')}>Period{arrow('period')}</button></th>
                <th className="px-4 py-3"><button type="button" onClick={() => sortBy('updated')}>Updated{arrow('updated')}</button></th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((kpi) => {
                const m = kpi.measured;
                const owner = kpi.owner_user_id_user?.full_name ?? kpi.scope.toLowerCase();
                return (
                  <tr key={kpi.id} className="border-t border-slate-100 transition-colors hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => onOpen(kpi.id)} className="text-left font-medium text-slate-900 hover:text-green-800">
                        {kpi.name}
                      </button>
                      <p className="text-xs text-slate-500">{MODE_LABELS[kpi.mode]}</p>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{owner}</td>
                    <td className="px-4 py-3 text-slate-600">{kpi.department_name ?? '-'}</td>
                    <td className="px-4 py-3 text-slate-600">{kpi.target_value === null ? '-' : formatValue(kpi.target_value, kpi.unit_symbol)}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {kpi.mode === 'QUANTITATIVE'
                        ? m?.actual_value != null ? formatValue(m.actual_value, kpi.unit_symbol) : <span className="text-slate-400">Not entered</span>
                        : '-'}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {m?.achievement != null ? formatPercent(m.achievement) : <span className="font-normal text-slate-400">Not measured</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{m?.gap != null ? formatValue(m.gap, kpi.unit_symbol) : '-'}</td>
                    <td className="px-4 py-3 text-slate-600">{formatNumber(kpi.weight)}%</td>
                    <td className="px-4 py-3 text-slate-600">
                      {PERIODS[kpi.period]}
                      <span className="block text-xs text-slate-400">{date(kpi.period_start)} to {date(kpi.period_end)}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{date(m?.last_update_at ?? null) ?? <span className="text-slate-400">Never</span>}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2 py-0.5 text-xs ${statusTone(kpi.status)}`}>{statusLabel(kpi.status)}</span>
                    </td>
                    <td className="px-4 py-3">
                      {isAuthority && kpi.status === 'PENDING_APPROVAL' && kpi.owner_user_id !== userId ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={approve.isPending}
                          onClick={async () => {
                            setError(null);
                            try {
                              await approve.mutateAsync(kpi.id);
                            } catch (caught) {
                              setError(errorMessage(caught));
                            }
                          }}
                        >
                          Quick approve
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data && pages > 1 ? (
        <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
          <span>{data.total} in all</span>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span>Page {page} of {pages}</span>
            <Button type="button" size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        </div>
      ) : data ? (
        <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">{data.total} in all</p>
      ) : null}
    </section>
  );
}
