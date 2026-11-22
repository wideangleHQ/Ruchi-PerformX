'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { dashboardAnalyticsApi, type AnalyticsFilters } from '@/api/dashboard-analytics';
import { FilterBar } from '@/components/filters/FilterBar';
import { ReportsPanel } from '@/components/reports/ReportsPanel';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { kpiHref, taskListHref } from '@/lib/filters';
import { formatNumber, formatPercent } from '@/components/kpi/display';
import { Empty, Metric, Panel, Skeleton } from '@/components/employees/parts';
import { notificationHref } from '@/lib/notification-links';


const rate = (value: number | null) => (value === null ? null : `${formatNumber(value)}%`);

/** Where a source record opens. Audit entity names are the table names, not the notification kinds. */
const ENTITY_KIND: Record<string, string> = { company_asset: 'asset', asset_handover: 'asset' };

/** A row of labelled bars. Every bar is a count or a mean taken from the server response. */
function Bars({ items, unit = '' }: { items: { label: string; value: number | null; sub?: string }[]; unit?: string }) {
  const peak = Math.max(1, ...items.map((i) => i.value ?? 0));
  return (
    <div className="flex h-44 items-end gap-2 overflow-x-auto">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-[2.25rem] flex-1 flex-col items-center gap-1.5">
          <span className="text-xs font-medium text-slate-700">{item.value === null ? '-' : formatNumber(item.value)}</span>
          <div className="flex h-24 w-full items-end rounded-md bg-slate-50 px-1.5">
            {item.value === null ? (
              <div className="mb-1 h-2 w-full rounded border border-dashed border-slate-300" title="No data" />
            ) : (
              <div
                className="w-full rounded-t bg-green-700 transition-all"
                style={{ height: `${Math.max(item.value > 0 ? 4 : 0, (item.value / peak) * 100)}%` }}
                title={`${item.label}: ${formatNumber(item.value)}${unit}${item.sub ? ` (${item.sub})` : ''}`}
              />
            )}
          </div>
          <span className="text-[11px] text-slate-500">{item.label}</span>
        </div>
      ))}
    </div>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
            {head.map((h) => (
              <th key={h} className="py-2 pr-4 font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/**
 * The management section of the home dashboard, for MD, EA, PA and HOD. One
 * request returns every figure for the current filters, and the server decides
 * what the caller may see; the filters here only ask. Clicking a department
 * narrows the whole section to it, and every name or title opens its record.
 */
export function ManagementAnalytics() {
  const filters = useUrlFilters(['fy', 'month', 'from', 'to', 'department', 'employee', 'state', 'priority']);
  const { values } = filters;
  const query: AnalyticsFilters = {
    ...(values.fy ? { fy: Number(values.fy) } : {}),
    ...(values.month ? { month: Number(values.month) } : {}),
    ...(values.from && values.to ? { from: values.from, to: values.to } : {}),
    ...(values.department ? { department_id: values.department } : {}),
    ...(values.employee ? { employee_id: values.employee } : {}),
    ...(values.state ? { status: values.state as AnalyticsFilters['status'] } : {}),
    ...(values.priority ? { priority: values.priority as AnalyticsFilters['priority'] } : {}),
  };

  const { data, isLoading, isError, error, isPlaceholderData } = useQuery({
    queryKey: ['dashboard', 'analytics', query],
    queryFn: () => dashboardAnalyticsApi.get(query),
    placeholderData: keepPreviousData,
  });

  const heading = (
    <div className="border-t border-slate-200 pt-6">
      <h2 className="text-xl font-semibold tracking-tight text-slate-900">Management analytics</h2>
      <p className="mb-4 text-sm text-slate-500">
        {data ? `${data.filters.window.start.slice(0, 10)} to ${new Date(new Date(data.filters.window.end).getTime() - 86_400_000).toISOString().slice(0, 10)}` : ''}
      </p>
      <FilterBar
        filters={filters}
        fields={['year', 'month', 'range', 'department', 'employee', 'state', 'priority']}
        years={data?.filters.financialYears}
      />
    </div>
  );

  if (isError) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    return (
      <section className="space-y-6">
        {heading}
        <Empty>
          {status === 403
            ? 'That filter is outside your department scope.'
            : status === 400
              ? 'Those filters do not fit together. Clear them and try again.'
              : 'Management analytics could not be loaded.'}
        </Empty>
      </section>
    );
  }
  if (isLoading || !data) {
    return (
      <section className="space-y-6">
        {heading}
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      </section>
    );
  }

  const { overview: o, departmentTable, workforce: w, kpi, execution: e, management: m } = data;
  const windowFrom = data.filters.window.start.slice(0, 10);
  const windowTo = new Date(new Date(data.filters.window.end).getTime() - 86_400_000).toISOString().slice(0, 10);
  const carry = {
    department: values.department,
    // Totals that leave a department out link to exactly the departments they counted.
    departments: data.filters.excludesDepartments ? data.filters.departmentIds : undefined,
    employee: values.employee,
    priority: values.priority,
    from: windowFrom,
    to: windowTo,
  };
  const tasks = (state?: string) => taskListHref({ ...carry, ...(state ? { state } : {}) });

  return (
    <section className={`space-y-6 transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}>
      {heading}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Metric label="Employees" value={o.employees} href={`/employees${values.department ? `?department=${values.department}` : ""}`} />
        <Metric label="Active" value={o.activeEmployees} href={`/employees?active=true${values.department ? `&department=${values.department}` : ""}`} hint={`${o.departments} department${o.departments === 1 ? '' : 's'}`} />
        <Metric label="Tasks assigned" value={o.assigned} href={tasks()} />
        <Metric label="Completion rate" value={rate(o.completionRate)} href={tasks("completed")} hint="Rejected tasks are not counted" />
        <Metric label="Completed" value={o.completed} href={tasks("completed")} />
        <Metric label="Pending" value={o.pending} href={tasks("open")} />
        <Metric label="Overdue" value={o.overdue} href={tasks("overdue")} />
        <Metric label="Active KPIs" value={kpi.active} href={kpiHref({ tab: "analytics", fy: values.fy, month: values.month, from: values.from, to: values.to, department: values.department, employee: values.employee })} hint={kpi.measured ? `${kpi.meeting} of ${kpi.measured} measured are on target` : 'None measured yet'} />
      </div>

      <Panel title="Departments" action={<span className="text-xs text-slate-500">Select a department to drill in</span>}>
        {departmentTable.length === 0 ? (
          <Empty>No departments in scope.</Empty>
        ) : (
          <Table head={['Department', 'Employees', 'Assigned', 'Completed', 'Pending', 'Overdue', 'Completion', 'KPI achieved']}>
            {departmentTable.map((d) => (
              <tr
                key={d.id}
                onClick={() => filters.set({ department: d.id })}
                className={`cursor-pointer border-t border-slate-100 transition-colors hover:bg-slate-50 ${values.department === d.id ? 'bg-green-50/50' : ''}`}
              >
                <td className="py-2 pr-4 font-medium text-slate-900">{d.name}</td>
                <td className="py-2 pr-4 text-slate-600"><Link href={`/employees?department=${d.id}`} onClick={(event) => event.stopPropagation()} className="hover:text-green-800 hover:underline">{d.employees}</Link></td>
                <td className="py-2 pr-4 text-slate-600"><Link href={taskListHref({ ...carry, department: d.id })} onClick={(event) => event.stopPropagation()} className="hover:text-green-800 hover:underline">{d.assigned}</Link></td>
                <td className="py-2 pr-4 text-slate-600"><Link href={taskListHref({ ...carry, department: d.id, state: "completed" })} onClick={(event) => event.stopPropagation()} className="hover:text-green-800 hover:underline">{d.completed}</Link></td>
                <td className="py-2 pr-4 text-slate-600"><Link href={taskListHref({ ...carry, department: d.id, state: "open" })} onClick={(event) => event.stopPropagation()} className="hover:text-green-800 hover:underline">{d.pending}</Link></td>
                <td className="py-2 pr-4 text-slate-600"><Link href={taskListHref({ ...carry, department: d.id, state: "overdue" })} onClick={(event) => event.stopPropagation()} className="hover:text-green-800 hover:underline">{d.overdue}</Link></td>
                <td className="py-2 pr-4 text-slate-600">{rate(d.completionRate) ?? <span className="text-slate-400">No tasks</span>}</td>
                <td className="py-2 text-slate-600">{d.kpiCount ? (formatPercent(d.kpiAchievement) === '-' ? <span className="text-slate-400">Not measured</span> : formatPercent(d.kpiAchievement)) : <span className="text-slate-400">No KPIs</span>}</td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Task creation and completion by month">
          {e.monthly.every((x) => x.created === 0 && x.completedOn === 0) ? (
            <Empty>No tasks in this period.</Empty>
          ) : (
            <>
              <p className="mb-2 text-xs text-slate-500">Tasks created each month</p>
              <Bars items={e.monthly.map((x) => ({ label: x.label, value: x.created, sub: `${x.completed} completed, ${x.overdue} overdue` }))} />
              <p className="mb-2 mt-4 text-xs text-slate-500">Tasks completed each month</p>
              <Bars items={e.monthly.map((x) => ({ label: x.label, value: x.completedOn }))} />
            </>
          )}
        </Panel>

        <div className="space-y-6">
          <Panel title="Overdue ageing">
            <Bars items={e.ageing.map((b) => ({ label: b.label, value: b.count }))} />
          </Panel>
          <Panel title="Priority">
            <Bars items={e.priorities.map((p) => ({ label: p.priority.toLowerCase(), value: p.count }))} />
          </Panel>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="Top performers"
          action={w.scorePeriod ? <span className="text-xs text-slate-500">Stored points, {w.scorePeriod.month}/{w.scorePeriod.year}</span> : undefined}
        >
          {w.topPerformers.length === 0 ? (
            <Empty>No monthly scores are stored for this period.</Empty>
          ) : (
            <ol className="divide-y divide-slate-100">
              {w.topPerformers.map((p, index) => (
                <li key={p.id}>
                  <Link href={`/employees/${p.id}`} className="flex items-center justify-between gap-3 py-2.5 text-sm transition-colors hover:text-green-800">
                    <span className="min-w-0">
                      <span className="text-slate-400">{index + 1}. </span>
                      <span className="font-medium text-slate-900">{p.name}</span>
                      <span className="ml-2 text-xs text-slate-500">{p.department}</span>
                    </span>
                    <span className="shrink-0 font-semibold text-slate-900">{formatNumber(p.points)}</span>
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </Panel>

        <Panel title="Score distribution">
          {w.distribution.length === 0 ? (
            <Empty>No monthly scores are stored for this period.</Empty>
          ) : (
            <>
              <p className="mb-2 text-xs text-slate-500">{w.scored} scored employees, split into five equal ranges of stored points</p>
              <Bars items={w.distribution.map((b) => ({ label: `${b.from}-${b.to}`, value: b.count }))} />
            </>
          )}
        </Panel>

        <Panel title="Average score by month">
          {w.trend.length === 0 ? (
            <Empty>No monthly scores have been stored in this period.</Empty>
          ) : (
            <Bars items={w.trend.map((t) => ({ label: t.label, value: t.averagePoints, sub: `${t.employees} employees` }))} unit=" points" />
          )}
        </Panel>

        <Panel title="Heaviest workloads">
          {w.workload.length === 0 ? (
            <Empty>Nobody has open tasks for these filters.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {w.workload.map((p) => (
                <li key={p.id}>
                  <Link href={`/employees/${p.id}`} className="flex items-center justify-between py-2.5 text-sm hover:text-green-800">
                    <span className="font-medium text-slate-900">{p.name}</span>
                    <span className="text-slate-500">
                      {p.open} open{p.overdue ? <span className="text-rose-600"> · {p.overdue} overdue</span> : null}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-4 border-t border-slate-100 pt-3 text-sm text-slate-500">
            Participation: {w.participation.withSelfActions} of {w.participation.employees} employees logged a self-action in this period
            {w.participation.rate !== null ? ` (${formatNumber(w.participation.rate)}%)` : ''}.
          </p>
        </Panel>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="KPI achievement trend"
          action={<Link href="/kpis" className="text-xs font-medium text-green-700 hover:underline">Open KPI register</Link>}
        >
          {kpi.trend.every((t) => t.averageAchievement === null) ? (
            <Empty>No KPI values have been entered in this period.</Empty>
          ) : (
            <Bars items={kpi.trend.map((t) => ({ label: t.label, value: t.averageAchievement, sub: `${t.measured} measured` }))} unit="%" />
          )}
        </Panel>
        <Panel title="KPIs needing attention">
          {kpi.active === 0 ? (
            <Empty>No published KPI covers this period.</Empty>
          ) : kpi.attention.length === 0 ? (
            <Empty>Every measured KPI is at or above 70%.</Empty>
          ) : (
            <>
              <p className="mb-2 text-xs text-slate-500">Below 70% achieved, or ending soon with no update. Average achieved: {kpi.averageAchievement === null ? 'not measured' : `${formatNumber(kpi.averageAchievement)}%`}</p>
              <ul className="divide-y divide-slate-100">
                {kpi.attention.map((k) => (
                  <li key={k.id}>
                    <Link href={`/kpis?kpi=${k.id}`} className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-green-800">
                      <span className="min-w-0 truncate">
                        <span className="font-medium text-slate-900">{k.name}</span>
                        <span className="ml-2 text-xs text-slate-500">{k.department}</span>
                      </span>
                      <span className="shrink-0 text-slate-600">{k.achievement === null ? 'No update' : formatPercent(k.achievement)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>

        <Panel title="Oldest overdue tasks">
          {e.oldestOverdue.length === 0 ? (
            <Empty>No overdue tasks.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {e.oldestOverdue.map((t) => (
                <li key={t.id}>
                  <Link href={`/tasks/${t.id}`} className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-green-800">
                    <span className="min-w-0 truncate font-medium text-slate-900">{t.title}</span>
                    <span className="shrink-0 text-xs text-slate-500">
                      {t.assignee ?? 'Unassigned'} · due {new Date(t.dueDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel title="Management activity">
        <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <Metric label="Pending requests" value={m.pendingApprovals} href="/requests" />
          <Metric label="Transfer requests" value={m.transferRequests} href="/transfers" />
          <Metric label="Open escalations" value={m.escalations} />
          <Metric label="Awaiting verification" value={m.outstandingReviews} href={taskListHref({ ...carry, status: "HOD_VERIFIED_PENDING" })} />
        </div>
        {m.recentActions.length === 0 ? (
          <Empty>No recent audit activity.</Empty>
        ) : (
          <ul className="divide-y divide-slate-100">
            {m.recentActions.map((a) => {
              const href = notificationHref({ entityType: ENTITY_KIND[a.entity] ?? a.entity, entityId: a.entityId, taskId: undefined });
              const text = (
                <>
                  <span className="font-medium text-slate-900">{a.by.full_name}</span>
                  <span className="text-slate-600"> {a.action.replace(/_/g, ' ').toLowerCase()} </span>
                  <span className="text-slate-500">{a.entity.replace(/_/g, ' ')}</span>
                </>
              );
              return (
                <li key={a.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  {href ? <Link href={href} className="min-w-0 truncate hover:text-green-800">{text}</Link> : <span className="min-w-0 truncate">{text}</span>}
                  <span className="shrink-0 text-xs text-slate-400">{a.at ? new Date(a.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <ReportsPanel />
    </section>
  );
}
