import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma, role_enum, task_status_enum } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { DepartmentScopeService } from '../../common/services/department-scope.service';
import { DepartmentQueryHelper } from '../../common/helpers/department-query.helper';
import {
  isDigitalMarketingDepartment,
  isRestrictedFromDigitalMarketing,
} from '../../common/helpers/department-restriction.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { KpiService } from '../kpi/kpi.service';
import { FINANCIAL_YEAR_START_MONTH, financialYearOf } from '../leave/leave-days';
import { DashboardAnalyticsQueryDto } from './dto/dashboard-analytics-query.dto';

const DONE: task_status_enum[] = [
  task_status_enum.COMPLETED,
  task_status_enum.REVIEWED,
  task_status_enum.CLOSED,
  task_status_enum.HOD_VERIFIED,
];
const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const avg = (values: number[]) =>
  values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null;

/**
 * Management analytics for the home dashboard (MD, EA, PA, HOD).
 *
 * Everything for one request comes from one scoped read of `tasks` plus a few
 * grouped reads, and every figure is derived from those same rows, so the
 * organisation total, the department table and the charts cannot disagree.
 * Scores and KPI figures come from the stored `performance_scores` and from
 * `KpiService.measuredSet`, the code the KPI screens already use.
 *
 * ponytail: the task rows for one financial year are read into memory and
 * counted in JS. Ceiling is a few tens of thousands of tasks; past that, move
 * the counts into GROUP BY queries.
 */
@Injectable()
export class DashboardAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly departmentScope: DepartmentScopeService,
    private readonly kpis: KpiService,
  ) {}

  /**
   * Throws `ForbiddenException` when the requested department or employee is
   * outside the caller's scope, rather than quietly returning an empty page,
   * so a manipulated query is visible as one.
   */
  async analytics(query: DashboardAnalyticsQueryDto, user: JwtPayload) {
    const now = new Date();
    const scope = await this.departmentScope.resolveDepartmentScope(user);

    const allDepartments = await this.prisma.departments.findMany({
      where: scope.unrestricted ? {} : { id: { in: scope.departmentIds } },
      select: { id: true, name: true, sort_order: true },
      orderBy: [{ sort_order: 'asc' }, { name: 'asc' }],
    });
    const departments = isRestrictedFromDigitalMarketing(user.role)
      ? allDepartments.filter((d) => !isDigitalMarketingDepartment(d.name))
      : allDepartments;
    const visibleIds = departments.map((d) => d.id);
    const nameOf = new Map(departments.map((d) => [d.id, d.name]));

    if (query.department_id && !visibleIds.includes(query.department_id)) {
      throw new ForbiddenException('Outside your department scope');
    }
    if (query.employee_id) {
      const subject = await this.prisma.users.findFirst({
        where: { id: query.employee_id, deleted_at: null },
        select: { department_id: true },
      });
      if (!subject?.department_id || !visibleIds.includes(subject.department_id)) {
        throw new ForbiddenException('Outside your department scope');
      }
      if (query.department_id && subject.department_id !== query.department_id) {
        throw new BadRequestException('That employee is not in the selected department');
      }
    }
    const deptIds = query.department_id ? [query.department_id] : visibleIds;

    // ---- window: a financial year, optionally narrowed to one month of it
    const currentFy = financialYearOf(now);
    const fy = query.fy ?? currentFy;
    let start = new Date(Date.UTC(fy, FINANCIAL_YEAR_START_MONTH, 1));
    let end = new Date(Date.UTC(fy + 1, FINANCIAL_YEAR_START_MONTH, 1));
    if (query.month) {
      const year = query.month >= FINANCIAL_YEAR_START_MONTH + 1 ? fy : fy + 1;
      start = new Date(Date.UTC(year, query.month - 1, 1));
      end = new Date(Date.UTC(year, query.month, 1));
    }

    if (query.from || query.to) {
      if (!query.from || !query.to) throw new BadRequestException('A date range needs both from and to');
      const first = new Date(`${query.from.slice(0, 10)}T00:00:00.000Z`);
      const last = new Date(`${query.to.slice(0, 10)}T00:00:00.000Z`);
      if (last < first) throw new BadRequestException('The range ends before it starts');
      if (last.getTime() - first.getTime() > 366 * DAY_MS * 2) {
        throw new BadRequestException('A range can span at most two years');
      }
      start = first;
      end = new Date(last.getTime() + DAY_MS);
    }

    const oldest = await this.prisma.tasks.aggregate({ _min: { created_at: true } });
    const firstFy = oldest._min.created_at ? financialYearOf(oldest._min.created_at) : currentFy;
    const financialYears = Array.from({ length: currentFy - firstFy + 1 }, (_, i) => currentFy - i);

    const userWhere: Prisma.usersWhereInput = {
      deleted_at: null,
      pending_approval: false,
      role: { not: role_enum.VENDOR },
      department_id: { in: deptIds },
    };

    const taskWhere: Prisma.tasksWhereInput = {
      deleted_at: null,
      department_id: { in: deptIds },
      created_at: { gte: start, lt: end },
      ...(query.employee_id ? { assigned_to_id: query.employee_id } : {}),
      ...(query.priority ? { priority: query.priority } : {}),
    };

    const [rows, employeeGroups, activeEmployees, selfActionUsers, scoreMonthRow] = await Promise.all([
      this.prisma.tasks.findMany({
        where: taskWhere,
        select: {
          id: true,
          title: true,
          department_id: true,
          assigned_to_id: true,
          status: true,
          priority: true,
          due_date: true,
          created_at: true,
          completed_at: true,
        },
      }),
      this.prisma.users.groupBy({ by: ['department_id'], where: userWhere, _count: true }),
      this.prisma.users.count({ where: { ...userWhere, is_active: true } }),
      this.prisma.self_actions.groupBy({
        by: ['created_by_id'],
        where: {
          deleted_at: null,
          created_at: { gte: start, lt: end },
          users: userWhere,
        },
      }),
      this.prisma.performance_scores.findFirst({
        where: {
          users: userWhere,
          ...(query.month
            ? { month: query.month, year: start.getUTCFullYear() }
            : { OR: this.fyPeriods(start, end, now) }),
        },
        orderBy: [{ year: 'desc' }, { month: 'desc' }],
        select: { month: true, year: true },
      }),
    ]);

    // ---- classify once; every task figure below comes from `shown`
    const classify = (row: (typeof rows)[number]) => {
      const done = !!row.status && DONE.includes(row.status);
      const rejected = row.status === task_status_enum.REJECTED;
      const open = !done && !rejected;
      return { done, rejected, open, overdue: open && row.due_date < now };
    };
    const tagged = rows.map((row) => ({ row, ...classify(row) }));
    const shown = tagged.filter((t) =>
      query.status === 'completed' ? t.done : query.status === 'open' ? t.open && !t.overdue : query.status === 'overdue' ? t.overdue : true,
    );

    const tally = (items: typeof tagged) => {
      const completed = items.filter((t) => t.done).length;
      const overdue = items.filter((t) => t.overdue).length;
      const open = items.filter((t) => t.open).length;
      const rejected = items.filter((t) => t.rejected).length;
      return {
        assigned: items.length,
        completed,
        pending: open - overdue,
        overdue,
        rejected,
        completionRate: pct(completed, items.length - rejected),
      };
    };

    // ---- KPI: the register's own analytics, so both screens give one answer
    const kpi = await this.kpis.analytics(
      {
        fy,
        ...(query.from && query.to ? { from: query.from, to: query.to } : {}),
        ...(query.month ? { month: query.month } : {}),
        ...(query.department_id ? { department_id: query.department_id } : {}),
        ...(query.employee_id ? { owner_user_id: query.employee_id } : {}),
      },
      user,
    );
    const kpiByDept = new Map(kpi.byDepartment.map((d) => [d.id, d]));

    // ---- people: scores, workload, participation
    const periodScore = scoreMonthRow ?? null;
    const [scoreRows, scoreTrend, workloadUsers] = await Promise.all([
      periodScore
        ? this.prisma.performance_scores.findMany({
            where: { month: periodScore.month, year: periodScore.year, users: { ...userWhere, ...(query.employee_id ? { id: query.employee_id } : {}) } },
            orderBy: { final_score: 'desc' },
            select: {
              final_score: true,
              users: { select: { id: true, full_name: true, department_id: true } },
            },
          })
        : Promise.resolve([]),
      this.prisma.performance_scores.groupBy({
        by: ['year', 'month'],
        where: { OR: this.fyPeriods(start, end, now), users: userWhere },
        _avg: { final_score: true },
        _count: true,
        orderBy: [{ year: 'asc' }, { month: 'asc' }],
      }),
      this.prisma.users.findMany({ where: userWhere, select: { id: true, full_name: true } }),
    ]);
    const points = scoreRows.map((r) => Number(r.final_score ?? 0));
    const lo = Math.min(...points);
    const hi = Math.max(...points);
    const BINS = 5;
    const width = (hi - lo) / BINS || 1;
    const distribution = points.length
      ? Array.from({ length: BINS }, (_, i) => {
          const from = lo + i * width;
          const to = i === BINS - 1 ? hi : lo + (i + 1) * width;
          return {
            from: Math.round(from),
            to: Math.round(to),
            count: points.filter((p) => (i === BINS - 1 ? p >= from : p >= from && p < to)).length,
          };
        })
      : [];

    const names = new Map(workloadUsers.map((u) => [u.id, u.full_name]));
    const load = new Map<string, { open: number; overdue: number }>();
    for (const t of shown) {
      if (!t.open || !t.row.assigned_to_id) continue;
      const entry = load.get(t.row.assigned_to_id) ?? { open: 0, overdue: 0 };
      entry.open += 1;
      if (t.overdue) entry.overdue += 1;
      load.set(t.row.assigned_to_id, entry);
    }
    const workload = [...load.entries()]
      .map(([id, v]) => ({ id, name: names.get(id) ?? 'Unknown', ...v }))
      .sort((a, b) => b.overdue - a.overdue || b.open - a.open)
      .slice(0, 8);

    // ---- trends by month inside the window
    const buckets = new Map<string, { label: string; created: number; completed: number; open: number; overdue: number; rejected: number; completedOn: number }>();
    const cursor = new Date(start);
    while (cursor < end) {
      buckets.set(`${cursor.getUTCFullYear()}-${cursor.getUTCMonth()}`, {
        label: `${MONTHS[cursor.getUTCMonth()]} ${String(cursor.getUTCFullYear()).slice(2)}`,
        created: 0, completed: 0, open: 0, overdue: 0, rejected: 0, completedOn: 0,
      });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    for (const t of shown) {
      const made = t.row.created_at!;
      const bucket = buckets.get(`${made.getUTCFullYear()}-${made.getUTCMonth()}`);
      if (bucket) {
        bucket.created += 1;
        if (t.done) bucket.completed += 1;
        else if (t.overdue) bucket.overdue += 1;
        else if (t.open) bucket.open += 1;
        else bucket.rejected += 1;
      }
      if (t.done && t.row.completed_at) {
        const c = buckets.get(`${t.row.completed_at.getUTCFullYear()}-${t.row.completed_at.getUTCMonth()}`);
        if (c) c.completedOn += 1;
      }
    }

    const ageing = [
      { label: '1-7 days', min: 1, max: 7 },
      { label: '8-30 days', min: 8, max: 30 },
      { label: '31-90 days', min: 31, max: 90 },
      { label: 'Over 90 days', min: 91, max: Infinity },
    ].map((band) => ({
      label: band.label,
      count: shown.filter((t) => {
        if (!t.overdue) return false;
        const days = Math.ceil((now.getTime() - t.row.due_date.getTime()) / DAY_MS);
        return days >= band.min && days <= band.max;
      }).length,
    }));

    const priorities = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((priority) => ({
      priority,
      count: shown.filter((t) => t.row.priority === priority).length,
    }));

    const employeesByDept = new Map(employeeGroups.map((g) => [g.department_id, g._count]));
    const totalEmployees = employeeGroups.reduce((sum, g) => sum + g._count, 0);

    // ---- management activity, using the same scoped filters as the home counters
    const dept = { unrestricted: false, departmentIds: deptIds };
    const [requests, transfers, escalations, reviews, recent] = await Promise.all([
      this.prisma.task_requests.count({
        where: { status: 'PENDING', ...DepartmentQueryHelper.buildRequestDepartmentFilter(dept) },
      }),
      this.prisma.task_transfers.count({
        where: { status: 'PENDING', ...DepartmentQueryHelper.buildTransferDepartmentFilter(dept) },
      }),
      this.prisma.task_escalations.count({
        where: { is_resolved: false, ...DepartmentQueryHelper.buildEscalationDepartmentFilter(dept) },
      }),
      this.prisma.tasks.count({
        where: { deleted_at: null, department_id: { in: deptIds }, status: task_status_enum.HOD_VERIFIED_PENDING },
      }),
      this.prisma.audit_logs.findMany({
        where: { users: userWhere },
        orderBy: { created_at: 'desc' },
        take: 8,
        select: {
          id: true,
          action: true,
          entity: true,
          entity_id: true,
          created_at: true,
          users: { select: { id: true, full_name: true } },
        },
      }),
    ]);

    const oldestOverdue = shown
      .filter((t) => t.overdue)
      .sort((a, b) => a.row.due_date.getTime() - b.row.due_date.getTime())
      .slice(0, 6)
      .map((t) => ({ id: t.row.id, title: t.row.title, dueDate: t.row.due_date, assignee: t.row.assigned_to_id ? (names.get(t.row.assigned_to_id) ?? null) : null }));

    return {
      filters: {
        fy,
        financialYears,
        month: query.month ?? null,
        departmentId: query.department_id ?? null,
        employeeId: query.employee_id ?? null,
        status: query.status ?? null,
        priority: query.priority ?? null,
        // Which departments the totals cover, and whether any were left out for this role.
        departmentIds: deptIds,
        excludesDepartments: !query.department_id && visibleIds.length < allDepartments.length,
        window: { start, end },
      },
      departments: departments.map((d) => ({ id: d.id, name: d.name })),
      overview: {
        employees: totalEmployees,
        activeEmployees,
        departments: query.department_id ? 1 : visibleIds.length,
        ...tally(shown),
      },
      departmentTable: deptIds.map((id) => ({
        id,
        name: nameOf.get(id) ?? 'Unknown',
        employees: employeesByDept.get(id) ?? 0,
        ...tally(shown.filter((t) => t.row.department_id === id)),
        kpiCount: kpiByDept.get(id)?.count ?? 0,
        kpiAchievement: kpiByDept.get(id)?.averageAchievement ?? null,
      })),
      workforce: {
        scorePeriod: periodScore,
        scored: points.length,
        topPerformers: scoreRows.slice(0, 5).map((r) => ({
          id: r.users.id,
          name: r.users.full_name,
          department: r.users.department_id ? (nameOf.get(r.users.department_id) ?? null) : null,
          points: Number(r.final_score ?? 0),
        })),
        distribution,
        trend: scoreTrend.map((p) => ({
          label: `${MONTHS[p.month - 1]} ${String(p.year).slice(2)}`,
          averagePoints: p._avg.final_score === null ? null : Math.round(Number(p._avg.final_score) * 10) / 10,
          employees: p._count,
        })),
        workload,
        participation: {
          employees: totalEmployees,
          withSelfActions: selfActionUsers.length,
          rate: pct(selfActionUsers.length, totalEmployees),
        },
      },
      kpi: {
        active: kpi.overview.active,
        measured: kpi.overview.measured,
        meeting: kpi.overview.meeting,
        below: kpi.overview.below,
        averageAchievement: kpi.overview.averageAchievement,
        trend: kpi.trend,
        attention: kpi.attention,
      },
      execution: { monthly: [...buckets.values()], ageing, priorities, oldestOverdue },
      management: {
        pendingApprovals: requests,
        transferRequests: transfers,
        escalations,
        outstandingReviews: reviews,
        recentActions: recent.map((r) => ({
          id: r.id,
          action: r.action,
          entity: r.entity,
          entityId: r.entity_id,
          at: r.created_at,
          by: r.users,
        })),
      },
    };
  }

  /** `performance_scores` has no date column, so a window is a list of (year, month) pairs. */
  private fyPeriods(start: Date, end: Date, now: Date) {
    const last = end < now ? end : now;
    const out: { year: number; month: number }[] = [];
    const cursor = new Date(start);
    while (cursor < last) {
      out.push({ year: cursor.getUTCFullYear(), month: cursor.getUTCMonth() + 1 });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return out.length ? out : [{ year: start.getUTCFullYear(), month: start.getUTCMonth() + 1 }];
  }
}
