import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, role_enum, task_status_enum } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { DepartmentScopeService } from '../../common/services/department-scope.service';
import { DepartmentQueryHelper } from '../../common/helpers/department-query.helper';
import {
  isDigitalMarketingDepartment,
  isRestrictedFromDigitalMarketing,
} from '../../common/helpers/department-restriction.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { canResetPassword } from '../users/password-reset.policy';
import { ScoringService } from '../scoring/scoring.service';
import { KpiService } from '../kpi/kpi.service';
import { EmployeeListQueryDto, EmployeeProfileQueryDto } from './dto/employee-query.dto';

const DIRECTORY_ROLES: role_enum[] = [role_enum.MD, role_enum.EA, role_enum.PA, role_enum.HOD];

/** Statuses that mean the work is done, matching what the scoring cron counts as completed. */
const DONE: task_status_enum[] = [
  task_status_enum.COMPLETED,
  task_status_enum.REVIEWED,
  task_status_enum.CLOSED,
  task_status_enum.HOD_VERIFIED,
];
/** Done, or withdrawn. Neither is pending work. */
const NOT_OPEN: task_status_enum[] = [...DONE, task_status_enum.REJECTED];

const DAY_MS = 86_400_000;

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly departmentScope: DepartmentScopeService,
    private readonly scoring: ScoringService,
    private readonly kpis: KpiService,
  ) {}

  /**
   * Employees the caller may see: real internal accounts (no vendors, no
   * sign-ups still awaiting approval) inside their department scope. MD, EA and
   * PA are unrestricted; a HOD is held to their own departments.
   */
  private async visible(user: JwtPayload): Promise<Prisma.usersWhereInput> {
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    return {
      deleted_at: null,
      pending_approval: false,
      role: { not: role_enum.VENDOR },
      ...DepartmentQueryHelper.buildUserDepartmentFilter(scope),
    };
  }

  /**
   * Headline counts for the caller's scope. `withPerformance` is the number of
   * people who have at least one stored monthly score, not people with a score
   * of zero.
   */
  async summary(user: JwtPayload) {
    const where = await this.visible(user);
    const [total, active, byDepartment, scored] = await Promise.all([
      this.prisma.users.count({ where }),
      this.prisma.users.count({ where: { ...where, is_active: true } }),
      this.prisma.users.groupBy({ by: ['department_id'], where, _count: true }),
      this.prisma.performance_scores.groupBy({ by: ['user_id'], where: { users: where } }),
    ]);
    return {
      total,
      active,
      inactive: total - active,
      departments: byDepartment.filter((row) => row.department_id).length,
      withPerformance: scored.length,
    };
  }

  /** The directory page: server-side search, filters, sort and pagination. */
  async list(query: EmployeeListQueryDto, user: JwtPayload) {
    const base = await this.visible(user);
    const term = query.q?.trim();
    const where: Prisma.usersWhereInput = {
      AND: [
        base,
        query.department_id ? { department_id: query.department_id } : {},
        query.role ? { role: query.role } : {},
        query.active ? { is_active: query.active === 'true' } : {},
        term
          ? {
              OR: [
                { full_name: { contains: term, mode: 'insensitive' } },
                { username: { contains: term, mode: 'insensitive' } },
                { personnel_number: { contains: term, mode: 'insensitive' } },
              ],
            }
          : {},
      ],
    };

    const dir = query.order ?? 'asc';
    const orderBy: Prisma.usersOrderByWithRelationInput[] = [
      query.sort === 'department'
        ? { departments: { name: dir } }
        : query.sort === 'role'
          ? { role: dir }
          : query.sort === 'joined'
            ? { joined_on: dir }
            : { full_name: dir },
      { id: 'asc' },
    ];

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.users.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          full_name: true,
          username: true,
          personnel_number: true,
          role: true,
          is_active: true,
          joined_on: true,
          departments: { select: { id: true, name: true } },
        },
      }),
      this.prisma.users.count({ where }),
    ]);

    return {
      data: rows.map((row) => ({
        id: row.id,
        fullName: row.full_name,
        username: row.username,
        personnelNumber: row.personnel_number,
        role: row.role,
        isActive: row.is_active ?? false,
        joinedOn: row.joined_on,
        department: row.departments,
        canResetPassword: canResetPassword(user, row),
      })),
      total,
      page,
      limit,
      hasMore: page * limit < total,
    };
  }

  /**
   * One employee's profile with performance, KPI, activity and history.
   *
   * Allowed for the person themselves, and for MD, EA, PA and HOD inside their
   * department scope. Throws `NotFoundException` for an unknown id and
   * `ForbiddenException` for anyone else, so a direct URL or API call by a
   * colleague gets nothing. Scores come from the existing scoring service and
   * stored `performance_scores`; task counts are read from `tasks` with the
   * same open/done split the scoring cron uses.
   *
   * MD, EA and PA are kept out of Digital Marketing performance numbers, the
   * rule `ScoringService` already applies; the identity section still shows
   * and `performanceRestricted` says why the rest is empty.
   */
  async profile(id: string, query: EmployeeProfileQueryDto, user: JwtPayload) {
    const target = await this.prisma.users.findFirst({
      where: { id, deleted_at: null },
      select: {
        id: true,
        full_name: true,
        username: true,
        email: true,
        mobile_number: true,
        personnel_number: true,
        role: true,
        is_active: true,
        joined_on: true,
        created_at: true,
        reporting_to_id: true,
        department_id: true,
        departments: { select: { id: true, name: true } },
      },
    });
    if (!target) throw new NotFoundException('Employee not found');

    if (target.id !== user.sub) {
      const allowed = DIRECTORY_ROLES.includes(user.role);
      const scope = await this.departmentScope.resolveDepartmentScope(user);
      const inScope =
        scope.unrestricted ||
        (!!target.department_id && scope.departmentIds.includes(target.department_id));
      if (!allowed || !inScope) throw new ForbiddenException('Outside your department scope');
    }

    const manager = target.reporting_to_id
      ? await this.prisma.users.findUnique({
          where: { id: target.reporting_to_id },
          select: { id: true, full_name: true },
        })
      : null;

    const overview = {
      id: target.id,
      fullName: target.full_name,
      username: target.username,
      email: target.email,
      mobileNumber: target.mobile_number,
      personnelNumber: target.personnel_number,
      role: target.role,
      isActive: target.is_active ?? false,
      joinedOn: target.joined_on,
      createdAt: target.created_at,
      department: target.departments,
      reportingTo: manager ? { id: manager.id, fullName: manager.full_name } : null,
    };

    const restricted =
      target.id !== user.sub &&
      isRestrictedFromDigitalMarketing(user.role) &&
      isDigitalMarketingDepartment(target.departments?.name);
    if (restricted) return { overview, performanceRestricted: true };

    const now = new Date();
    const month = query.month ?? now.getMonth() + 1;
    const year = query.year ?? now.getFullYear();
    const months = query.months ?? 12;
    const mine = { assigned_to_id: id, deleted_at: null };

    const [byStatus, overdue, recent, finished, actions, actionCounts, detail, trend, kpi] =
      await Promise.all([
        this.prisma.tasks.groupBy({ by: ['status'], where: mine, _count: true }),
        this.prisma.tasks.count({
          where: { ...mine, status: { notIn: NOT_OPEN }, due_date: { lt: now } },
        }),
        this.prisma.tasks.findMany({
          where: mine,
          orderBy: { updated_at: 'desc' },
          take: 8,
          select: { id: true, title: true, status: true, priority: true, due_date: true, updated_at: true },
        }),
        this.prisma.tasks.findMany({
          where: { ...mine, status: { in: DONE }, completed_at: { not: null } },
          orderBy: { completed_at: 'desc' },
          take: 100,
          select: { created_at: true, accepted_at: true, completed_at: true, due_date: true },
        }),
        this.prisma.self_actions.findMany({
          where: { created_by_id: id, deleted_at: null },
          orderBy: { updated_at: 'desc' },
          take: 8,
          select: { id: true, title: true, status: true, priority: true, updated_at: true },
        }),
        this.prisma.self_actions.groupBy({
          by: ['status'],
          where: { created_by_id: id, deleted_at: null },
          _count: true,
        }),
        this.scoring.getDetailedScoreProfile(id, month, year, user).catch(() => null),
        this.scoring.getEmployeeScoreTrend(id, { month, year }, months),
        this.kpis.analytics({ owner_user_id: id }, user).catch(() => null),
      ]);

    const count = (statuses: task_status_enum[]) =>
      byStatus
        .filter((row) => row.status && statuses.includes(row.status))
        .reduce((sum, row) => sum + row._count, 0);
    const completed = count(DONE);
    const total = byStatus.reduce((sum, row) => sum + row._count, 0);
    const rejected = count([task_status_enum.REJECTED]);
    const open = total - completed - rejected;
    const counted = completed + open;

    const days = finished
      .map((task) => {
        const end = task.completed_at as Date;
        const start = task.accepted_at ?? task.created_at ?? end;
        return (end.getTime() - start.getTime()) / DAY_MS;
      })
      .filter((d) => d >= 0);
    const onTime = finished.filter((task) => (task.completed_at as Date) <= task.due_date).length;

    return {
      overview,
      performanceRestricted: false,
      period: { month, year },
      scores: detail ? { at: detail.atScore, ps: detail.psScore } : null,
      tasks: {
        total,
        completed,
        pending: open - overdue,
        overdue,
        rejected,
        // Rejected work is not owed, so it stays out of the rate. No tasks means no rate.
        completionRate: counted > 0 ? Math.round((completed / counted) * 1000) / 10 : null,
        onTimeRate: finished.length ? Math.round((onTime / finished.length) * 1000) / 10 : null,
        avgDaysToComplete: days.length
          ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10
          : null,
        sampleSize: finished.length,
      },
      recentTasks: recent,
      selfActions: {
        counts: Object.fromEntries(actionCounts.map((row) => [row.status, row._count])),
        recent: actions,
      },
      history: trend.trend,
      kpi: kpi && {
        overview: kpi.overview,
        trend: kpi.trend,
        remarks: kpi.remarks,
      },
    };
  }
}
