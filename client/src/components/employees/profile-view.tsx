'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { employeesApi } from '@/api/employees';
import { useAuth } from '@/context/AuthContext';
import { AuditList } from '@/components/audit/AuditList';
import { formatNumber, formatPercent, formatValue, statusLabel } from '@/components/kpi/display';
import { kpiHref, taskListHref } from '@/lib/filters';
import { Avatar, Empty, Metric, Panel, ROLE_LABELS, Skeleton } from '@/components/employees/parts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const date = (value: string | null) =>
  value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
const label = (value: string) => value.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

/**
 * One employee's profile. `id` is an employee id, or `me` for the caller's own.
 * Everything shown is what `GET /employees/:id` returned; a figure the server
 * could not measure arrives as null and renders as unavailable, never as zero.
 */
const AUDIT_ROLES = ['MD', 'EA', 'PA', 'HOD', 'EMPLOYEE'];

export function ProfileView({ id, backHref, backLabel }: { id: string; backHref?: string; backLabel?: string }) {
  const { user: authUser } = useAuth();
  const now = new Date();
  const [period, setPeriod] = useState({ month: now.getMonth() + 1, year: now.getFullYear() });
  const [months, setMonths] = useState(12);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['employees', 'profile', id, period, months],
    queryFn: () => employeesApi.profile(id, { ...period, months }),
  });

  const back = backHref ? (
    <Link href={backHref} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
      <ArrowLeft size={15} />
      {backLabel ?? 'Back'}
    </Link>
  ) : null;

  if (isError) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    return (
      <div className="space-y-4">
        {back}
        <Empty>
          {status === 403
            ? 'You do not have access to this profile.'
            : status === 404
              ? 'This employee does not exist.'
              : 'The profile could not be loaded.'}
        </Empty>
      </div>
    );
  }
  if (isLoading || !data) {
    return (
      <div className="space-y-4">
        {back}
        <Skeleton className="h-32 w-full" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const { overview: o, tasks, scores, history, recentTasks, selfActions } = data;
  const at = scores?.at;
  const ps = scores?.ps;
  const atValue = at && at.status !== 'NOT_CALCULATED' ? formatNumber(at.score) : null;
  const psValue = ps && ps.kpis.length > 0 ? formatNumber(ps.ps_score) : null;
  const scored = history?.filter((point) => point.hasScore) ?? [];
  const peak = Math.max(100, ...scored.map((point) => point.points ?? 0));

  return (
    <div className="space-y-6">
      {back}

      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <Avatar name={o.fullName} size={72} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{o.fullName}</h1>
              <span className={`text-sm ${o.isActive ? 'text-green-700' : 'text-slate-400'}`}>
                {o.isActive ? 'Active' : 'Inactive'}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              {[ROLE_LABELS[o.role] ?? o.role, o.department?.name].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
        <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-4 text-sm lg:grid-cols-4">
          {(
            [
              ['Employee ID', o.personnelNumber],
              ['Username', `@${o.username}`],
              ['Email', o.email],
              ['Mobile', o.mobileNumber],
              ['Joined', date(o.joinedOn)],
              ['Reports to', o.reportingTo?.fullName ?? null],
              ['Account created', date(o.createdAt)],
            ] as [string, string | null][]
          ).map(([name, value]) => (
            <div key={name} className="min-w-0">
              <dt className="text-xs uppercase tracking-wide text-slate-400">{name}</dt>
              <dd className="mt-0.5 truncate text-slate-800">{value ?? <span className="text-slate-400">Not recorded</span>}</dd>
            </div>
          ))}
        </dl>
      </section>

      {data.performanceRestricted ? (
        <Empty>Performance data for this department is not available to your role.</Empty>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-slate-900">Performance</h2>
            <div className="flex items-center gap-2 text-sm">
              <label className="text-slate-500" htmlFor="period">Month</label>
              <input
                id="period"
                type="month"
                value={`${period.year}-${String(period.month).padStart(2, '0')}`}
                max={`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`}
                onChange={(event) => {
                  const [year, month] = event.target.value.split('-').map(Number);
                  if (year && month) setPeriod({ month, year });
                }}
                className="rounded-lg border border-slate-200 px-3 py-1.5"
              />
            </div>
          </div>

          <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Metric label="AT score" value={atValue} hint={atValue ? 'Assigned tasks, out of 100' : 'Not calculated for this month'} />
            <Metric label="PS score" value={psValue} hint={psValue ? 'From published KPIs' : 'No KPIs cover this month'} />
            <Metric
              label="Task completion"
              value={tasks?.completionRate != null ? `${formatNumber(tasks.completionRate)}%` : null}
              hint={tasks ? `${tasks.completed} of ${tasks.completed + tasks.pending + tasks.overdue} owed tasks` : undefined}
            />
            <Metric
              label="On-time delivery"
              value={tasks?.onTimeRate != null ? `${formatNumber(tasks.onTimeRate)}%` : null}
              hint={tasks?.sampleSize ? `Last ${tasks.sampleSize} completed tasks` : 'No completed tasks yet'}
            />
          </section>

          <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Metric label="Completed" value={tasks ? tasks.completed : null} href={taskListHref({ employee: o.id, state: 'completed' })} />
            <Metric label="Pending" value={tasks ? tasks.pending : null} href={taskListHref({ employee: o.id, state: 'open' })} />
            <Metric label="Overdue" value={tasks ? tasks.overdue : null} href={taskListHref({ employee: o.id, state: 'overdue' })} />
            <Metric
              label="Avg days to complete"
              value={tasks?.avgDaysToComplete != null ? formatNumber(tasks.avgDaysToComplete) : null}
              hint="From acceptance to completion"
            />
          </section>

          <div className="grid gap-6 lg:grid-cols-2">
            <Panel
              title="KPIs this month"
              action={<Link href={kpiHref({ tab: 'analytics', employee: o.id })} className="text-xs font-medium text-green-700 hover:underline">All KPIs</Link>}
            >
              {ps && ps.kpis.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
                        <th className="py-2 pr-3">KPI</th>
                        <th className="py-2 pr-3">Target</th>
                        <th className="py-2 pr-3">Actual</th>
                        <th className="py-2 pr-3">Achieved</th>
                        <th className="py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ps.kpis.map((kpi) => (
                        <tr key={kpi.id} className="border-t border-slate-100">
                          <td className="py-2 pr-3 text-slate-800">{kpi.name}</td>
                          <td className="py-2 pr-3 text-slate-600">{formatValue(kpi.target_value, kpi.unit_symbol)}</td>
                          <td className="py-2 pr-3 text-slate-600">{formatValue(kpi.actual_value, kpi.unit_symbol)}</td>
                          <td className="py-2 pr-3 text-slate-600">{formatPercent(kpi.achievement)}</td>
                          <td className="py-2 text-slate-600">{statusLabel(kpi.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty>No KPI covers this month.</Empty>
              )}
            </Panel>

            <Panel title="Recent task activity">
              {recentTasks && recentTasks.length > 0 ? (
                <ul className="divide-y divide-slate-100">
                  {recentTasks.map((task) => (
                    <li key={task.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate text-slate-800">{task.title}</span>
                        <span className="block text-xs text-slate-500">Due {date(task.due_date)}</span>
                      </span>
                      <span className="shrink-0 text-xs text-slate-500">{label(task.status)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>No tasks assigned yet.</Empty>
              )}
            </Panel>
          </div>

          <Panel title="Self-actions">
            {selfActions && selfActions.recent.length > 0 ? (
              <>
                <p className="mb-3 text-sm text-slate-500">
                  {Object.entries(selfActions.counts)
                    .map(([status, count]) => `${count} ${label(status).toLowerCase()}`)
                    .join(' · ')}
                </p>
                <ul className="divide-y divide-slate-100">
                  {selfActions.recent.map((action) => (
                    <li key={action.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                      <span className="truncate text-slate-800">{action.title}</span>
                      <span className="shrink-0 text-xs text-slate-500">{label(action.status)}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <Empty>No self-actions recorded.</Empty>
            )}
          </Panel>

          {data.kpi && data.kpi.overview.active > 0 ? (
            <Panel
              title="KPI achievement"
            >
              <p className="mb-3 text-sm text-slate-500">
                {data.kpi.overview.active} active KPI{data.kpi.overview.active === 1 ? '' : 's'}
                {data.kpi.overview.measured
                  ? `, ${data.kpi.overview.meeting} of ${data.kpi.overview.measured} measured on target, average ${formatNumber(data.kpi.overview.averageAchievement)}%`
                  : ', none measured yet'}
                .
              </p>
              {data.kpi.trend.some((t) => t.averageAchievement !== null) ? (
                <div className="flex h-36 items-end gap-2 overflow-x-auto">
                  {data.kpi.trend.map((t) => (
                    <div key={t.label} className="flex min-w-[2.25rem] flex-1 flex-col items-center gap-1.5">
                      <span className="text-xs font-medium text-slate-700">{t.averageAchievement === null ? '-' : `${formatNumber(t.averageAchievement)}%`}</span>
                      <div className="flex h-20 w-full items-end rounded-md bg-slate-50 px-1.5">
                        {t.averageAchievement === null ? (
                          <div className="mb-1 h-2 w-full rounded border border-dashed border-slate-300" title="No value entered by this month" />
                        ) : (
                          <div className="w-full rounded-t bg-green-700" style={{ height: `${Math.max(4, Math.min(100, t.averageAchievement))}%` }} title={`${t.label}: ${formatNumber(t.averageAchievement)}%`} />
                        )}
                      </div>
                      <span className="text-[11px] text-slate-500">{t.label}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {data.kpi.remarks.length > 0 ? (
                <ul className="mt-4 divide-y divide-slate-100 border-t border-slate-100">
                  {data.kpi.remarks.slice(0, 4).map((r) => (
                    <li key={r.id} className="py-2 text-sm">
                      <Link href={`/kpis?kpi=${r.kpiId}`} className="font-medium text-slate-900 hover:text-green-800">{r.kpi}</Link>
                      <p className="text-slate-600">{r.remarks}</p>
                    </li>
                  ))}
                </ul>
              ) : null}
            </Panel>
          ) : null}

          <Panel
            title="Performance history"
            action={
              <select
                aria-label="History length"
                value={months}
                onChange={(event) => setMonths(Number(event.target.value))}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
              >
                {[6, 12, 24].map((n) => (
                  <option key={n} value={n}>
                    Last {n} months
                  </option>
                ))}
              </select>
            }
          >
            {scored.length === 0 ? (
              <Empty>No monthly scores have been stored for this period.</Empty>
            ) : (
              <>
                <p className="mb-3 text-xs text-slate-500">
                  Points stored by the monthly scoring run, with tasks completed that month. Months with no stored score are left blank.
                </p>
                <div className="flex h-48 items-end gap-2 overflow-x-auto">
                  {history?.map((point) => (
                    <div key={`${point.year}-${point.month}`} className="flex min-w-[2.25rem] flex-1 flex-col items-center gap-1.5">
                      <span className="text-xs font-medium text-slate-700">{point.hasScore ? formatNumber(point.points) : '-'}</span>
                      <div className="flex h-28 w-full items-end rounded-md bg-slate-50 px-1.5">
                        {point.hasScore ? (
                          <div
                            className="w-full rounded-t bg-green-700 transition-all"
                            style={{ height: `${Math.max(4, ((point.points ?? 0) / peak) * 100)}%` }}
                            title={`${point.points} points`}
                          />
                        ) : (
                          <div className="mb-1 h-2 w-full rounded border border-dashed border-slate-300" title="No score stored" />
                        )}
                      </div>
                      <span className="text-[11px] text-slate-500">{MONTHS[point.month - 1]}</span>
                      <span className="text-[11px] text-slate-400">{point.hasScore ? `${point.assignedTasksCompleted} done` : ''}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </Panel>
          {id === 'me' && authUser && AUDIT_ROLES.includes(authUser.role) ? (
            <Panel title="My recent activity">
              <AuditList pageSize={8} />
            </Panel>
          ) : null}
        </>
      )}
    </div>
  );
}
