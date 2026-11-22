'use client';

import { useState } from 'react';
import Link from 'next/link';
import { KpiAnalyticsFilters, KpiAnalyticsRow, KpiMode } from '@/api/kpi';
import { useKpiAnalytics } from '@/hooks/useKpi';
import { FilterBar } from '@/components/filters/FilterBar';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { Empty, Metric, Panel, Skeleton } from '@/components/employees/parts';
import { MODE_LABELS, formatNumber, formatPercent, formatValue } from '@/components/kpi/display';

const select = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm';

function Trend({ items }: { items: { label: string; value: number | null; measured: number }[] }) {
  const peak = Math.max(100, ...items.map((i) => i.value ?? 0));
  return (
    <div className="flex h-44 items-end gap-2 overflow-x-auto">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-[2.25rem] flex-1 flex-col items-center gap-1.5">
          <span className="text-xs font-medium text-slate-700">{item.value === null ? '-' : `${formatNumber(item.value)}%`}</span>
          <div className="relative flex h-24 w-full items-end rounded-md bg-slate-50 px-1.5">
            <div className="absolute inset-x-0 border-t border-dashed border-slate-300" style={{ bottom: `${(100 / peak) * 100}%` }} title="Target (100%)" />
            {item.value === null ? (
              <div className="mb-1 h-2 w-full rounded border border-dashed border-slate-300" title="No values entered by this month" />
            ) : (
              <div
                className="w-full rounded-t bg-green-700 transition-all"
                style={{ height: `${Math.max(4, (item.value / peak) * 100)}%` }}
                title={`${item.label}: ${formatNumber(item.value)}% across ${item.measured} measured KPI${item.measured === 1 ? '' : 's'}`}
              />
            )}
          </div>
          <span className="text-[11px] text-slate-500">{item.label}</span>
        </div>
      ))}
    </div>
  );
}

function KpiRows({ rows, onOpen }: { rows: KpiAnalyticsRow[]; onOpen: (id: string) => void }) {
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((k) => (
        <li key={k.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
          <span className="min-w-0">
            <button type="button" onClick={() => onOpen(k.id)} className="block max-w-full truncate text-left font-medium text-slate-900 hover:text-green-800">
              {k.name}
            </button>
            <span className="block truncate text-xs text-slate-500">
              {k.owner?.id ? (
                <Link href={`/employees/${k.owner.id}`} className="hover:underline">{k.owner.name}</Link>
              ) : (
                k.department ?? 'Shared'
              )}
              {k.gap ? ` · ${formatValue(k.gap, k.unitSymbol)} to go` : ''}
            </span>
          </span>
          <span className="shrink-0 text-slate-700">{k.achievement === null ? 'No value' : formatPercent(k.achievement)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Analytics for the KPIs the caller can see. Everything is one response from
 * `GET /kpis/analytics`; the filters only ask, and the server decides what is
 * visible. Only published KPIs count, an unmeasured KPI is "not measured"
 * rather than a failure, and the trend is replayed from recorded updates, so
 * months before the first value are blank.
 */
export function KpiAnalyticsView({ onOpen }: { onOpen: (id: string) => void }) {
  const shared = useUrlFilters(['fy', 'month', 'from', 'to', 'department', 'employee']);
  const { values } = shared;
  const [mode, setMode] = useState<KpiMode | undefined>();
  const filters: KpiAnalyticsFilters = {
    ...(values.fy ? { fy: Number(values.fy) } : {}),
    ...(values.month ? { month: Number(values.month) } : {}),
    ...(values.from && values.to ? { from: values.from, to: values.to } : {}),
    ...(values.department ? { department_id: values.department } : {}),
    ...(values.employee ? { owner_user_id: values.employee } : {}),
    ...(mode ? { mode } : {}),
  };
  const { data, isLoading, isError, error } = useKpiAnalytics(filters);

  if (isError) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    return <Empty>{status === 403 ? 'That filter is outside your department scope.' : 'KPI analytics could not be loaded.'}</Empty>;
  }
  if (isLoading || !data) {
    return (
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)}
      </div>
    );
  }
  const { overview: o } = data;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="max-w-xs">
          <select aria-label="Category" className={select} value={mode ?? ''} onChange={(e) => setMode((e.target.value || undefined) as KpiMode | undefined)}>
            <option value="">Every type</option>
            {(Object.keys(MODE_LABELS) as KpiMode[]).map((m) => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}
          </select>
        </div>
        <FilterBar filters={shared} fields={['year', 'month', 'range', 'department', 'employee']} years={data.filters.financialYears} />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Metric label="Active KPIs" value={o.active} hint={`${o.notMeasured} with no value yet`} />
        <Metric label="Meeting target" value={o.measured ? o.meeting : null} hint={o.measured ? `of ${o.measured} measured` : 'Nothing measured yet'} />
        <Metric label="Below target" value={o.measured ? o.below : null} />
        <Metric label="Average achievement" value={o.averageAchievement === null ? null : `${formatNumber(o.averageAchievement)}%`} hint="Measured KPIs only" />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Achievement trend">
          {data.trend.every((t) => t.averageAchievement === null) ? (
            <Empty>No values have been entered for these KPIs in this period.</Empty>
          ) : (
            <Trend items={data.trend.map((t) => ({ label: t.label, value: t.averageAchievement, measured: t.measured }))} />
          )}
        </Panel>

        <Panel title="Departments">
          {data.byDepartment.length === 0 ? (
            <Empty>No published KPIs in this view.</Empty>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
                  <th className="py-2 pr-3 font-medium">Department</th>
                  <th className="py-2 pr-3 font-medium">KPIs</th>
                  <th className="py-2 pr-3 font-medium">Meeting</th>
                  <th className="py-2 font-medium">Achieved</th>
                </tr>
              </thead>
              <tbody>
                {data.byDepartment.map((d) => (
                  <tr
                    key={d.id ?? 'none'}
                    onClick={() => d.id && shared.set({ department: d.id })}
                    className="cursor-pointer border-t border-slate-100 transition-colors hover:bg-slate-50"
                  >
                    <td className="py-2 pr-3 font-medium text-slate-900">{d.name}</td>
                    <td className="py-2 pr-3 text-slate-600">{d.count}</td>
                    <td className="py-2 pr-3 text-slate-600">{d.measured ? `${d.meeting} of ${d.measured}` : <span className="text-slate-400">None measured</span>}</td>
                    <td className="py-2 text-slate-600">{d.averageAchievement === null ? '-' : `${formatNumber(d.averageAchievement)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Needs attention">
          {data.attention.length === 0 ? <Empty>Nothing below 70% or overdue for a first value.</Empty> : <KpiRows rows={data.attention} onOpen={onOpen} />}
        </Panel>

        <Panel title="Top performing">
          {data.top.length === 0 ? <Empty>No KPI has a value yet.</Empty> : <KpiRows rows={data.top} onOpen={onOpen} />}
        </Panel>

        <Panel title="Owners">
          {data.byOwner.length === 0 ? (
            <Empty>No individual KPIs in this view.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.byOwner.map((p) => (
                <li key={p.id}>
                  <Link href={`/employees/${p.id}`} className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-green-800">
                    <span className="font-medium text-slate-900">{p.name}</span>
                    <span className="text-slate-500">
                      {p.count} KPI{p.count === 1 ? '' : 's'}
                      {p.below ? <span className="text-rose-600"> · {p.below} below</span> : null}
                      {p.averageAchievement !== null ? ` · ${formatNumber(p.averageAchievement)}%` : ''}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Recent remarks">
          {data.remarks.length === 0 ? (
            <Empty>No remarks have been recorded with values.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.remarks.map((r) => (
                <li key={r.id} className="py-2.5 text-sm">
                  <button type="button" onClick={() => onOpen(r.kpiId)} className="font-medium text-slate-900 hover:text-green-800">{r.kpi}</button>
                  <p className="text-slate-600">{r.remarks}</p>
                  <p className="text-xs text-slate-400">{r.by ?? 'Unknown'} · {new Date(r.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
