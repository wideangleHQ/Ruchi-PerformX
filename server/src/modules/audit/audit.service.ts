import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma, role_enum } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { DepartmentScopeService } from '../../common/services/department-scope.service';
import {
  isDigitalMarketingDepartment,
  isRestrictedFromDigitalMarketing,
} from '../../common/helpers/department-restriction.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { AuditQueryDto } from './dto/audit-query.dto';

/** The module a record belongs to, by the entity name each service already writes. */
export const AUDIT_MODULES: Record<string, string> = {
  tasks: 'Tasks',
  task_requests: 'Requests',
  task_transfers: 'Transfers',
  kpi: 'KPI',
  leave: 'Leave',
  users: 'Users and roles',
  projects: 'Projects',
  company_asset: 'Assets',
  asset_handover: 'Assets',
  vendors: 'Vendors',
  vendor_dashboard_access: 'Vendors',
  report: 'Reports',
};

/** Reads are logged by the score screens; they are not changes, so they stay out unless asked for. */
const READ_ACTION = /^VIEW_/;

const parse = (text: string | null): Record<string, unknown> | null => {
  if (!text) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : { value };
  } catch {
    return { value: text };
  }
};

/**
 * Read side of the audit log. Writing is `writeAudit`, called from the service
 * that makes the change; nothing here edits or deletes a row.
 */
@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly departmentScope: DepartmentScopeService,
  ) {}

  /**
   * Audit rows the caller may see, newest first unless sorted otherwise.
   *
   * Whose actions are visible follows the department of the person who acted:
   * an EMPLOYEE sees only their own, a HOD sees actions by people in their
   * departments, MD, EA and PA see everyone's except people in Digital
   * Marketing, the exclusion the dashboards already apply. The role and
   * department shown are the actor's current ones; the log does not store them.
   *
   * Throws `ForbiddenException` when a requested department is outside the
   * caller's scope.
   */
  async search(query: AuditQueryDto, user: JwtPayload) {
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    const and: Prisma.audit_logsWhereInput[] = [];

    if (user.role === role_enum.EMPLOYEE) {
      and.push({ user_id: user.sub });
    } else {
      const departments = await this.prisma.departments.findMany({
        where: scope.unrestricted ? {} : { id: { in: scope.departmentIds } },
        select: { id: true, name: true },
      });
      const visible = (isRestrictedFromDigitalMarketing(user.role)
        ? departments.filter((d) => !isDigitalMarketingDepartment(d.name))
        : departments
      ).map((d) => d.id);
      if (query.department_id && !visible.includes(query.department_id)) {
        throw new ForbiddenException('Outside your department scope');
      }
      // An actor with no department (the MD office) stays visible to those who may see everyone.
      and.push({
        users: scope.unrestricted
          ? { OR: [{ department_id: { in: query.department_id ? [query.department_id] : visible } }, ...(query.department_id ? [] : [{ department_id: null }])] }
          : { department_id: { in: query.department_id ? [query.department_id] : visible } },
      });
    }

    if (!query.include_reads) and.push({ NOT: { action: { startsWith: 'VIEW_' } } });
    if (query.module) {
      const entities = Object.entries(AUDIT_MODULES).filter(([, label]) => label === query.module).map(([entity]) => entity);
      and.push({ entity: { in: entities.length ? entities : [query.module] } });
    }
    if (query.entity) and.push({ entity: query.entity });
    if (query.entity_id) and.push({ entity_id: query.entity_id });
    if (query.action) and.push({ action: query.action });
    if (query.user_id) and.push({ user_id: query.user_id });
    if (query.from || query.to) {
      and.push({
        created_at: {
          ...(query.from && { gte: new Date(`${query.from.slice(0, 10)}T00:00:00.000Z`) }),
          ...(query.to && { lt: new Date(new Date(`${query.to.slice(0, 10)}T00:00:00.000Z`).getTime() + 86_400_000) }),
        },
      });
    }
    const q = query.q?.trim();
    if (q) {
      and.push({
        OR: [
          { action: { contains: q, mode: 'insensitive' } },
          { entity: { contains: q, mode: 'insensitive' } },
          { new_value: { contains: q, mode: 'insensitive' } },
          { users: { full_name: { contains: q, mode: 'insensitive' } } },
          ...(/^[0-9a-f-]{36}$/i.test(q) ? [{ entity_id: q }] : []),
        ],
      });
    }

    const where: Prisma.audit_logsWhereInput = { AND: and };
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const dir = query.order ?? 'desc';
    const [rows, total] = await Promise.all([
      this.prisma.audit_logs.findMany({
        where,
        orderBy: [query.sort === 'action' ? { action: dir } : { created_at: dir }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { users: { select: { id: true, full_name: true, role: true, departments: { select: { id: true, name: true } } } } },
      }),
      this.prisma.audit_logs.count({ where }),
    ]);

    return {
      data: rows.map((row) => {
        const after = parse(row.new_value);
        const { reason, description, source, ...changes } = (after ?? {}) as Record<string, unknown>;
        return {
          id: row.id,
          action: row.action,
          module: AUDIT_MODULES[row.entity] ?? row.entity,
          entity: row.entity,
          entityId: row.entity_id,
          at: row.created_at,
          actor: {
            id: row.users.id,
            name: row.users.full_name,
            role: row.users.role,
            department: row.users.departments?.name ?? null,
          },
          description: (description as string | undefined) ?? null,
          reason: (reason as string | undefined) ?? null,
          source: (source as string | undefined) ?? null,
          before: parse(row.old_value),
          after: Object.keys(changes).length ? changes : null,
        };
      }),
      total,
      page,
      limit,
      hasMore: page * limit < total,
    };
  }

  /** The distinct actions in the log, for the filter list. */
  async actions(user: JwtPayload) {
    void user;
    const rows = await this.prisma.audit_logs.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } });
    return rows.map((r) => r.action).filter((a) => !READ_ACTION.test(a));
  }
}
