import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma, role_enum, task_status_enum } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { DepartmentScopeService } from '../../common/services/department-scope.service';
import { DepartmentQueryHelper } from '../../common/helpers/department-query.helper';
import { writeAudit } from '../../common/helpers/audit.helper';
import { Period, resolvePeriod, visibleDepartments } from '../../common/helpers/report-scope.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { AuditService } from '../audit/audit.service';
import { DashboardAnalyticsService } from '../dashboard/dashboard-analytics.service';
import { KpiService } from '../kpi/kpi.service';
import { LeaveService } from '../leave/leave.service';
import { TasksService } from '../tasks/tasks.service';
import { LEAVE_FINANCIAL_YEAR } from '../leave/leave-days';
import { ReportQueryDto, ReportType } from './dto/report-query.dto';
import { ReportColumn, ReportMeta, ReportRow, renderCsv, renderPdf, renderXlsx } from './report-files';

/** An export stops here. Past it a report is not a report, it is a database dump. */
export const MAX_EXPORT_ROWS = 5000;
const EXPORT_PAGE = 100;
const DAY_MS = 86_400_000;

const DONE: task_status_enum[] = [
  task_status_enum.COMPLETED,
  task_status_enum.REVIEWED,
  task_status_enum.CLOSED,
  task_status_enum.HOD_VERIFIED,
];

export interface ReportPage {
  type: ReportType;
  title: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  total: number;
  page: number;
  limit: number;
  summary: { label: string; value: string | number | null }[];
  period: { from: string; to: string };
  /** The filters that were applied, in words. */
  filters: string[];
  generatedAt: Date;
}

const col = (key: string, label: string, kind: ReportColumn['kind'] = 'text'): ReportColumn => ({ key, label, kind });
const pctOf = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * Reports for MD, EA, PA and HOD: one preview shape, one export path, the same
 * filters and the same scope as the screens they summarise. Every builder
 * reuses the service that already owns the data, so a report row and the
 * screen it came from cannot disagree, and each takes a page, so a preview
 * never loads a whole table. An export walks the same pages up to
 * `MAX_EXPORT_ROWS` and says so when it stops.
 *
 * ponytail: files are built in memory from at most that many rows. Past it,
 * stream from a cursor or run the export as a background job.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scopeService: DepartmentScopeService,
    private readonly dashboard: DashboardAnalyticsService,
    private readonly kpis: KpiService,
    private readonly tasks: TasksService,
    private readonly leave: LeaveService,
    private readonly audit: AuditService,
  ) {}

  /** What a role can run. Employees have their own profile and no reports. */
  catalog(user: JwtPayload) {
    const all = [
      ['organization', 'Organization and departments', 'Tasks, completion and KPI achievement by department'],
      ['employees', 'Employee performance', 'Task counts and the latest stored score for each employee'],
      ['kpis', 'KPI register', 'Target, actual, achievement and gap for each KPI'],
      ['tasks', 'Task execution', 'Every task with its assignee, status and due date'],
      ['participation', 'Participation', 'Self-actions logged and days with activity for each employee'],
      ['leave', 'Leave applications', 'Applications for FY 2026-27 with their status'],
      ['leave-balances', 'Leave balances', 'Entitlement, use and remaining days'],
      ['approvals', 'Pending approvals', 'Requests, transfers, leave and KPIs waiting on a decision'],
      ['audit', 'Audit activity', 'Who changed what, with before and after values'],
    ] as const;
    void user;
    return all.map(([type, title, description]) => ({ type, title, description }));
  }

  /**
   * One page of a report.
   *
   * Throws `BadRequestException` for a period that does not make sense or an
   * employee who is not in the chosen department, and `ForbiddenException` for
   * a department outside the caller's scope, exactly as the screens do.
   */
  async preview(type: ReportType, q: ReportQueryDto, user: JwtPayload, page = q.page ?? 1, limit = q.limit ?? 25): Promise<ReportPage> {
    let period: Period;
    try {
      period = resolvePeriod(q);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
    const departments = await visibleDepartments(this.prisma, this.scopeService, user);
    if (q.department_id && !departments.some((d) => d.id === q.department_id)) {
      throw new ForbiddenException('Outside your department scope');
    }
    const ctx = { q, user, period, departments, page, limit, now: new Date() };
    const built = await this.build(type, ctx);

    const named = departments.find((d) => d.id === q.department_id)?.name;
    const filters = [
      named && `Department: ${named}`,
      q.employee_id && 'One employee',
      q.state && `Progress: ${q.state === 'open' ? 'pending' : q.state}`,
      q.status && `Status: ${q.status.toLowerCase().replace(/_/g, ' ')}`,
      q.priority && `Priority: ${q.priority.toLowerCase()}`,
      q.kpi_status && `KPI status: ${q.kpi_status.toLowerCase().replace(/_/g, ' ')}`,
      q.mode && `KPI type: ${q.mode.toLowerCase()}`,
      q.module && `Module: ${q.module}`,
      q.action && `Action: ${q.action}`,
      q.q && `Search: ${q.q}`,
    ].filter((x): x is string => !!x);

    return {
      type,
      title: built.title,
      columns: built.columns,
      rows: built.rows,
      total: built.total,
      page,
      limit,
      summary: built.summary,
      period: { from: period.from, to: period.to },
      filters,
      generatedAt: ctx.now,
    };
  }

  /**
   * A downloadable file of the same rows the preview shows, for the same
   * filters and scope. The export is written to the audit log with the report,
   * format, filters and row count, in the same step as the data being read.
   */
  async export(type: ReportType, format: 'xlsx' | 'pdf' | 'csv', q: ReportQueryDto, user: JwtPayload) {
    let rows: ReportRow[] = [];
    let first: ReportPage | null = null;
    for (let page = 1; rows.length < MAX_EXPORT_ROWS; page += 1) {
      const result = await this.preview(type, q, user, page, EXPORT_PAGE);
      first ??= result;
      rows = rows.concat(result.rows);
      if (rows.length >= result.total || result.rows.length === 0) break;
    }
    const head = first as ReportPage;
    const truncated = rows.length > MAX_EXPORT_ROWS || head.total > rows.length;
    rows = rows.slice(0, MAX_EXPORT_ROWS);

    const meta: ReportMeta = {
      title: head.title,
      filters: head.filters,
      period: `${head.period.from} to ${head.period.to}`,
      generatedAt: head.generatedAt,
      generatedBy: await this.nameOf(user.sub),
      summary: head.summary,
      truncated,
    };
    const stamp = head.generatedAt.toISOString().slice(0, 10).replace(/-/g, '');
    const base = `ruchi-${type}-${stamp}`;

    await writeAudit(this.prisma, {
      userId: user.sub,
      action: 'REPORT_EXPORTED',
      entity: 'report',
      entityId: randomUUID(),
      after: { report: type, format, rows: rows.length, truncated, period: head.period, filters: head.filters },
      description: `${head.title} exported as ${format.toUpperCase()}`,
      source: 'export',
    });

    if (format === 'csv') {
      return { filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', body: Buffer.from(renderCsv(head.columns, rows), 'utf-8') };
    }
    if (format === 'pdf') {
      return { filename: `${base}.pdf`, contentType: 'application/pdf', body: Buffer.from(await renderPdf(meta, head.columns, rows)) };
    }
    return {
      filename: `${base}.xlsx`,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: await renderXlsx(meta, head.columns, rows),
    };
  }

  private async nameOf(userId: string) {
    const row = await this.prisma.users.findUnique({ where: { id: userId }, select: { full_name: true } });
    return row?.full_name ?? userId;
  }

  // ------------------------------------------------------------------ builders

  private build(type: ReportType, ctx: Ctx) {
    switch (type) {
      case 'organization': return this.organization(ctx);
      case 'employees': return this.employees(ctx);
      case 'kpis': return this.kpiRegister(ctx);
      case 'tasks': return this.taskReport(ctx);
      case 'participation': return this.participation(ctx);
      case 'leave': return this.leaveReport(ctx);
      case 'leave-balances': return this.leaveBalances(ctx);
      case 'approvals': return this.approvals(ctx);
      case 'audit': return this.auditReport(ctx);
    }
  }

  private async organization({ q, user, page, limit }: Ctx): Promise<Built> {
    const a = await this.dashboard.analytics(
      {
        ...(q.fy ? { fy: q.fy } : {}),
        ...(q.month ? { month: q.month } : {}),
        ...(q.from && q.to ? { from: q.from, to: q.to } : {}),
        ...(q.department_id ? { department_id: q.department_id } : {}),
        ...(q.employee_id ? { employee_id: q.employee_id } : {}),
        ...(q.state ? { status: q.state } : {}),
        ...(q.priority ? { priority: q.priority } : {}),
      } as never,
      user,
    );
    const rows = a.departmentTable.map((d) => ({
      department: d.name,
      employees: d.employees,
      assigned: d.assigned,
      completed: d.completed,
      pending: d.pending,
      overdue: d.overdue,
      rate: d.completionRate,
      kpis: d.kpiCount,
      kpiAchievement: d.kpiAchievement,
    }));
    const o = a.overview;
    return {
      title: 'Organization and department performance',
      columns: [
        col('department', 'Department'),
        col('employees', 'Employees', 'number'),
        col('assigned', 'Tasks assigned', 'number'),
        col('completed', 'Completed', 'number'),
        col('pending', 'Pending', 'number'),
        col('overdue', 'Overdue', 'number'),
        col('rate', 'Completion', 'percent'),
        col('kpis', 'Active KPIs', 'number'),
        col('kpiAchievement', 'KPI achievement', 'percent'),
      ],
      rows: rows.slice((page - 1) * limit, page * limit),
      total: rows.length,
      summary: [
        { label: 'Employees', value: o.employees },
        { label: 'Tasks assigned', value: o.assigned },
        { label: 'Completed', value: o.completed },
        { label: 'Overdue', value: o.overdue },
        { label: 'Completion rate', value: o.completionRate === null ? null : `${o.completionRate}%` },
      ],
    };
  }

  /** Active, non-vendor, approved people in the caller's departments. */
  private userWhere({ q, departments }: Ctx): Prisma.usersWhereInput {
    return {
      deleted_at: null,
      pending_approval: false,
      role: { not: role_enum.VENDOR },
      department_id: { in: q.department_id ? [q.department_id] : departments.map((d) => d.id) },
      ...(q.employee_id ? { id: q.employee_id } : {}),
    };
  }

  private taskWhere({ q, period, now }: Ctx, ids?: string[]): Prisma.tasksWhereInput {
    const open = { notIn: [...DONE, task_status_enum.REJECTED] };
    return {
      deleted_at: null,
      created_at: { gte: period.start, lt: period.end },
      ...(ids ? { assigned_to_id: { in: ids } } : {}),
      ...(q.priority ? { priority: q.priority } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.state === 'completed' ? { status: { in: DONE } } : {}),
      ...(q.state === 'open' ? { status: open, due_date: { gte: now } } : {}),
      ...(q.state === 'overdue' ? { status: open, due_date: { lt: now } } : {}),
    };
  }

  private async employees(ctx: Ctx): Promise<Built> {
    const { q, page, limit, period, now } = ctx;
    const where = this.userWhere(ctx);
    const [people, total] = await Promise.all([
      this.prisma.users.findMany({
        where,
        orderBy: [{ full_name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: { id: true, full_name: true, personnel_number: true, role: true, departments: { select: { name: true } } },
      }),
      this.prisma.users.count({ where }),
    ]);
    const ids = people.map((p) => p.id);
    const [byStatus, overdue, scores] = ids.length
      ? await Promise.all([
          this.prisma.tasks.groupBy({ by: ['assigned_to_id', 'status'], where: this.taskWhere(ctx, ids), _count: true }),
          this.prisma.tasks.groupBy({
            by: ['assigned_to_id'],
            where: { ...this.taskWhere(ctx, ids), status: { notIn: [...DONE, task_status_enum.REJECTED] }, due_date: { lt: now } },
            _count: true,
          }),
          this.prisma.performance_scores.findMany({
            where: { user_id: { in: ids }, OR: months(period, now) },
            orderBy: [{ year: 'desc' }, { month: 'desc' }],
            select: { user_id: true, month: true, year: true, final_score: true },
          }),
        ])
      : [[], [], []];
    const latest = new Map<string, (typeof scores)[number]>();
    for (const s of scores) if (!latest.has(s.user_id)) latest.set(s.user_id, s);

    const rows = people.map((p) => {
      const mine = byStatus.filter((g) => g.assigned_to_id === p.id);
      const count = (pred: (s: task_status_enum | null) => boolean) => mine.filter((g) => pred(g.status)).reduce((n, g) => n + g._count, 0);
      const assigned = count(() => true);
      const completed = count((s) => !!s && DONE.includes(s));
      const rejected = count((s) => s === task_status_enum.REJECTED);
      const late = overdue.find((g) => g.assigned_to_id === p.id)?._count ?? 0;
      const score = latest.get(p.id);
      return {
        employee: p.full_name,
        code: p.personnel_number,
        department: p.departments?.name ?? null,
        role: p.role,
        assigned,
        completed,
        pending: assigned - completed - rejected - late,
        overdue: late,
        rate: pctOf(completed, assigned - rejected),
        points: score ? num(score.final_score) : null,
        scoreMonth: score ? `${String(score.month).padStart(2, '0')}/${score.year}` : null,
      };
    });
    void q;
    return {
      title: 'Employee performance',
      columns: [
        col('employee', 'Employee'),
        col('code', 'Employee ID'),
        col('department', 'Department'),
        col('role', 'Role'),
        col('assigned', 'Tasks assigned', 'number'),
        col('completed', 'Completed', 'number'),
        col('pending', 'Pending', 'number'),
        col('overdue', 'Overdue', 'number'),
        col('rate', 'Completion', 'percent'),
        col('points', 'Latest stored points', 'number'),
        col('scoreMonth', 'Score month'),
      ],
      rows,
      total,
      summary: [{ label: 'Employees', value: total }],
    };
  }

  private async kpiRegister({ q, user, period, page, limit }: Ctx): Promise<Built> {
    const shared = {
      from: period.from,
      to: period.to,
      ...(q.department_id ? { department_id: q.department_id } : {}),
      ...(q.employee_id ? { owner_user_id: q.employee_id } : {}),
      ...(q.mode ? { mode: q.mode } : {}),
    };
    const [list, analytics] = await Promise.all([
      this.kpis.list({ ...shared, ...(q.kpi_status ? { status: q.kpi_status } : {}), sort: 'name', order: 'asc', page, limit } as never, user),
      this.kpis.analytics(shared as never, user),
    ]);
    const rows = (list.items as KpiRow[]).map((k) => {
      const m = k.measured;
      return {
        name: k.name,
        owner: k.owner_user_id_user?.full_name ?? null,
        department: k.department_name,
        type: k.mode.toLowerCase(),
        unit: k.unit_label,
        target: num(k.target_value),
        actual: m?.actual_value ?? null,
        achievement: m?.achievement ?? null,
        gap: m?.gap ?? null,
        weight: num(k.weight),
        frequency: k.period.toLowerCase(),
        start: new Date(k.period_start),
        end: new Date(k.period_end),
        status: k.status.toLowerCase().replace(/_/g, ' '),
        lastEntered: m?.last_update_at ? new Date(m.last_update_at) : null,
        source: 'Manual',
      };
    });
    const o = analytics.overview;
    return {
      title: 'KPI register',
      columns: [
        col('name', 'KPI'),
        col('owner', 'Owner'),
        col('department', 'Department'),
        col('type', 'Type'),
        col('unit', 'Unit'),
        col('target', 'Target', 'number'),
        col('actual', 'Actual', 'number'),
        col('achievement', 'Achievement', 'percent'),
        col('gap', 'Gap', 'number'),
        col('weight', 'Weight %', 'number'),
        col('frequency', 'Frequency'),
        col('start', 'Period start', 'date'),
        col('end', 'Period end', 'date'),
        col('status', 'Status'),
        col('lastEntered', 'Last value entered', 'date'),
        col('source', 'Data source'),
      ],
      rows,
      total: list.total,
      summary: [
        { label: 'Active KPIs', value: o.active },
        { label: 'Meeting target', value: o.measured ? o.meeting : null },
        { label: 'Below target', value: o.measured ? o.below : null },
        { label: 'Average achievement', value: o.averageAchievement === null ? null : `${o.averageAchievement}%` },
      ],
    };
  }

  private async taskReport(ctx: Ctx): Promise<Built> {
    const { q, user, period, departments, page, limit, now } = ctx;
    const result = await this.tasks.findAll(
      {
        page,
        limit,
        createdFrom: period.from,
        createdTo: new Date(period.end).toISOString().slice(0, 10),
        ...(q.department_id ? { ownerDepartmentId: q.department_id } : { ownerDepartmentIds: departments.map((d) => d.id) }),
        ...(q.employee_id ? { assignedToId: q.employee_id } : {}),
        ...(q.status ? { status: q.status } : {}),
        ...(q.priority ? { priority: q.priority } : {}),
        ...(q.state ? { state: q.state } : {}),
      } as never,
      user,
    );
    type T = {
      title: string; status: string | null; priority: string | null; due_date: Date; created_at: Date | null; completed_at: Date | null;
      users_tasks_assigned_to_idTousers?: { full_name: string } | null; departments?: { name: string } | null;
    };
    const rows = (result.data as unknown as T[]).map((t) => ({
      title: t.title,
      assignee: t.users_tasks_assigned_to_idTousers?.full_name ?? null,
      department: t.departments?.name ?? null,
      priority: t.priority?.toLowerCase() ?? null,
      status: t.status?.toLowerCase().replace(/_/g, ' ') ?? null,
      due: t.due_date,
      created: t.created_at,
      completed: t.completed_at,
      overdue: t.status && !DONE.includes(t.status as task_status_enum) && t.status !== 'REJECTED' && t.due_date < now ? 'Yes' : 'No',
    }));
    return {
      title: 'Task execution',
      columns: [
        col('title', 'Task'),
        col('assignee', 'Assignee'),
        col('department', 'Department'),
        col('priority', 'Priority'),
        col('status', 'Status'),
        col('due', 'Due', 'date'),
        col('created', 'Created', 'date'),
        col('completed', 'Completed', 'date'),
        col('overdue', 'Overdue'),
      ],
      rows,
      total: result.total,
      summary: [{ label: 'Tasks', value: result.total }],
    };
  }

  private async participation(ctx: Ctx): Promise<Built> {
    const { page, limit, period, now } = ctx;
    const where = this.userWhere(ctx);
    const [people, total] = await Promise.all([
      this.prisma.users.findMany({
        where,
        orderBy: [{ full_name: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: { id: true, full_name: true, departments: { select: { name: true } } },
      }),
      this.prisma.users.count({ where }),
    ]);
    const ids = people.map((p) => p.id);
    const actions = ids.length
      ? await this.prisma.self_actions.findMany({
          where: { created_by_id: { in: ids }, deleted_at: null, created_at: { gte: period.start, lt: period.end } },
          select: { created_by_id: true, created_at: true, status: true },
        })
      : [];
    const until = period.end < now ? period.end : now;
    const working = workingDays(period.start, until);
    const rows = people.map((p) => {
      const mine = actions.filter((a) => a.created_by_id === p.id);
      const days = new Set(mine.map((a) => a.created_at.toISOString().slice(0, 10))).size;
      return {
        employee: p.full_name,
        department: p.departments?.name ?? null,
        logged: mine.length,
        completed: mine.filter((a) => a.status === 'COMPLETED').length,
        days,
        working,
        consistency: pctOf(days, working),
      };
    });
    return {
      title: 'Participation and update consistency',
      columns: [
        col('employee', 'Employee'),
        col('department', 'Department'),
        col('logged', 'Self-actions logged', 'number'),
        col('completed', 'Completed', 'number'),
        col('days', 'Days with a self-action', 'number'),
        col('working', 'Working days so far', 'number'),
        col('consistency', 'Consistency', 'percent'),
      ],
      rows,
      total,
      summary: [
        { label: 'Employees', value: total },
        { label: 'Working days so far', value: working },
      ],
    };
  }

  private async leaveReport({ q, user, period, page, limit }: Ctx): Promise<Built> {
    const result = await this.leave.findOthers(user, {
      page,
      limit,
      ...(q.department_id ? { department_id: q.department_id } : {}),
      ...(q.employee_id ? { user_id: q.employee_id } : {}),
      start_date: period.from,
      end_date: period.to,
    } as never);
    type L = {
      user_id_user?: { full_name: string } | null; leave_type?: { name: string } | null; start_date: Date; end_date: Date;
      days_count: number; status: string; approved_by_id_user?: { full_name: string } | null; manager_id_user?: { full_name: string } | null;
      created_at: Date; approval_remark: string | null;
    };
    const rows = (result.items as unknown as L[]).map((l) => ({
      employee: l.user_id_user?.full_name ?? null,
      type: l.leave_type?.name ?? null,
      start: l.start_date,
      end: l.end_date,
      days: l.days_count,
      status: l.status.toLowerCase(),
      approver: l.approved_by_id_user?.full_name ?? l.manager_id_user?.full_name ?? null,
      applied: l.created_at,
      remark: l.approval_remark,
    }));
    return {
      title: 'Leave applications',
      columns: [
        col('employee', 'Employee'),
        col('type', 'Leave type'),
        col('start', 'From', 'date'),
        col('end', 'To', 'date'),
        col('days', 'Days', 'number'),
        col('status', 'Status'),
        col('approver', 'Approver or reviewer'),
        col('applied', 'Applied on', 'date'),
        col('remark', 'Decision remark'),
      ],
      rows,
      total: result.total,
      summary: [{ label: 'Applications', value: result.total }, { label: 'Financial year', value: `FY ${LEAVE_FINANCIAL_YEAR}-${String(LEAVE_FINANCIAL_YEAR + 1).slice(2)}` }],
    };
  }

  private async leaveBalances({ q, user, page, limit }: Ctx): Promise<Built> {
    const result = await this.leave.listBalances(
      { page, limit, year: LEAVE_FINANCIAL_YEAR, ...(q.department_id ? { department_id: q.department_id } : {}), ...(q.employee_id ? { user_id: q.employee_id } : {}) } as never,
      user,
    );
    type B = { user_id_user?: { full_name: string } | null; leave_type?: { name: string } | null; entitled: number; carried_over: number; used: number; remaining: number };
    const rows = (result.items as unknown as B[]).map((b) => ({
      employee: b.user_id_user?.full_name ?? null,
      type: b.leave_type?.name ?? null,
      entitled: b.entitled,
      carried: b.carried_over,
      used: b.used,
      remaining: b.remaining,
      utilisation: pctOf(b.used, b.entitled + b.carried_over),
    }));
    return {
      title: 'Leave balances and utilization',
      columns: [
        col('employee', 'Employee'),
        col('type', 'Leave type'),
        col('entitled', 'Entitled', 'number'),
        col('carried', 'Carried over', 'number'),
        col('used', 'Used', 'number'),
        col('remaining', 'Remaining', 'number'),
        col('utilisation', 'Utilization', 'percent'),
      ],
      rows,
      total: result.total,
      summary: [{ label: 'Balances', value: result.total }],
    };
  }

  /**
   * Everything waiting on a decision, from the tables that already hold it.
   *
   * ponytail: each source is read up to 200 rows, merged and paged in memory.
   * A queue that long wants a decision, not a longer report.
   */
  private async approvals({ q, user, page, limit, now, departments }: Ctx): Promise<Built> {
    const scope = { unrestricted: false, departmentIds: q.department_id ? [q.department_id] : departments.map((d) => d.id) };
    const [requests, transfers, leave, kpis] = await Promise.all([
      this.prisma.task_requests.findMany({
        where: { status: 'PENDING', ...DepartmentQueryHelper.buildRequestDepartmentFilter(scope) },
        orderBy: { created_at: 'asc' },
        take: 200,
        select: { id: true, title: true, type: true, created_at: true, requested_by_id: true, departments: { select: { name: true } } },
      }),
      this.prisma.task_transfers.findMany({
        where: { status: 'PENDING', ...DepartmentQueryHelper.buildTransferDepartmentFilter(scope) },
        orderBy: { created_at: 'asc' },
        take: 200,
        select: { id: true, created_at: true, initiated_by_id: true, tasks: { select: { title: true } }, departments_task_transfers_from_dept_idTodepartments: { select: { name: true } } },
      }),
      this.leave.findPending(user, { page: 1, limit: 100 } as never),
      this.kpis.list({ status: 'PENDING_APPROVAL', ...(q.department_id ? { department_id: q.department_id } : {}), page: 1, limit: 100 } as never, user),
    ]);
    const people = await this.prisma.users.findMany({
      where: { id: { in: [...new Set([...requests.map((r) => r.requested_by_id), ...transfers.map((t) => t.initiated_by_id)])] } },
      select: { id: true, full_name: true },
    });
    const nameOf = new Map(people.map((p) => [p.id, p.full_name]));
    type L = { user_id_user?: { full_name: string } | null; leave_type?: { name: string } | null; created_at: Date; manager_id_user?: { full_name: string } | null; days_count: number };
    const all = [
      ...requests.map((r) => ({ kind: 'Task request', record: r.title, by: nameOf.get(r.requested_by_id) ?? null, department: r.departments?.name ?? null, at: r.created_at, reviewer: null as string | null })),
      ...transfers.map((t) => ({ kind: 'Task transfer', record: t.tasks.title, by: nameOf.get(t.initiated_by_id) ?? null, department: t.departments_task_transfers_from_dept_idTodepartments.name, at: t.created_at, reviewer: null as string | null })),
      ...((leave.items as unknown as L[]).map((l) => ({ kind: 'Leave', record: `${l.leave_type?.name ?? 'Leave'}, ${l.days_count} day(s)`, by: l.user_id_user?.full_name ?? null, department: null as string | null, at: l.created_at, reviewer: l.manager_id_user?.full_name ?? null }))),
      ...(kpis.items as KpiRow[]).map((k) => ({ kind: 'KPI', record: k.name, by: k.created_by_id_user?.full_name ?? null, department: k.department_name, at: new Date(k.updated_at ?? k.created_at), reviewer: null as string | null })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());
    const rows = all.map((r) => ({
      kind: r.kind,
      record: r.record,
      by: r.by,
      department: r.department,
      submitted: r.at,
      waiting: Math.max(0, Math.floor((now.getTime() - r.at.getTime()) / DAY_MS)),
      reviewer: r.reviewer,
      state: 'Pending',
    }));
    return {
      title: 'Pending approvals',
      columns: [
        col('kind', 'Type'),
        col('record', 'Record'),
        col('by', 'Submitted by'),
        col('department', 'Department'),
        col('submitted', 'Submitted', 'date'),
        col('waiting', 'Days waiting', 'number'),
        col('reviewer', 'Assigned reviewer'),
        col('state', 'State'),
      ],
      rows: rows.slice((page - 1) * limit, page * limit),
      total: rows.length,
      summary: [
        { label: 'Waiting', value: rows.length },
        { label: 'Oldest (days)', value: rows.length ? Math.max(...rows.map((r) => r.waiting)) : null },
      ],
    };
  }

  private async auditReport({ q, user, period, page, limit }: Ctx): Promise<Built> {
    const result = await this.audit.search(
      {
        page,
        limit,
        from: period.from,
        to: period.to,
        sort: 'at',
        order: 'desc',
        ...(q.q ? { q: q.q } : {}),
        ...(q.module ? { module: q.module } : {}),
        ...(q.action ? { action: q.action } : {}),
        ...(q.department_id ? { department_id: q.department_id } : {}),
        ...(q.employee_id ? { user_id: q.employee_id } : {}),
      } as never,
      user,
    );
    const short = (v: unknown) => (v ? JSON.stringify(v).slice(0, 300) : null);
    const rows = result.data.map((e) => ({
      at: e.at,
      actor: e.actor.name,
      role: e.actor.role,
      department: e.actor.department,
      module: e.module,
      action: e.action,
      record: e.entityId,
      description: e.description,
      reason: e.reason,
      before: short(e.before),
      after: short(e.after),
    }));
    return {
      title: 'Audit activity',
      columns: [
        col('at', 'When', 'datetime'),
        col('actor', 'Who'),
        col('role', 'Role now'),
        col('department', 'Department now'),
        col('module', 'Module'),
        col('action', 'Action'),
        col('record', 'Record'),
        col('description', 'What'),
        col('reason', 'Reason'),
        col('before', 'Before'),
        col('after', 'After'),
      ],
      rows,
      total: result.total,
      summary: [{ label: 'Entries', value: result.total }],
    };
  }
}

interface Ctx {
  q: ReportQueryDto;
  user: JwtPayload;
  period: Period;
  departments: { id: string; name: string }[];
  page: number;
  limit: number;
  now: Date;
}

/** What the KPI list returns once owners and creators are resolved to names. */
type KpiRow = Awaited<ReturnType<KpiService['list']>>['items'][number] & {
  owner_user_id_user?: { full_name: string } | null;
  created_by_id_user?: { full_name: string } | null;
};

type Built = Pick<ReportPage, 'title' | 'columns' | 'rows' | 'total' | 'summary'>;

/** The (year, month) pairs a window touches, up to the present. */
function months(period: Period, now: Date) {
  const last = period.end < now ? period.end : now;
  const out: { year: number; month: number }[] = [];
  for (const c = new Date(period.start); c < last; c.setUTCMonth(c.getUTCMonth() + 1)) {
    out.push({ year: c.getUTCFullYear(), month: c.getUTCMonth() + 1 });
  }
  return out.length ? out : [{ year: period.start.getUTCFullYear(), month: period.start.getUTCMonth() + 1 }];
}

/** Days in `[start, end)` that are not a Sunday, the weekly off the scoring module uses. */
export function workingDays(start: Date, end: Date): number {
  let count = 0;
  for (let t = start.getTime(); t < end.getTime(); t += DAY_MS) if (new Date(t).getUTCDay() !== 0) count += 1;
  return count;
}
