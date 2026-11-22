import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { DashboardAnalyticsService } from './dashboard-analytics.service';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { DepartmentScope } from '../../common/types/department-scope.type';

const SALES = 'sales';
const STORES = 'stores';
const DM = 'dm';

const caller = (role: role_enum): JwtPayload => ({
  sub: 'caller',
  role,
  username: 'caller',
  departmentId: null,
  departmentIds: [],
  canAccessCareerHR: false,
});

const NOW = new Date();
const past = new Date(NOW.getTime() - 10 * 86_400_000);
const future = new Date(NOW.getTime() + 10 * 86_400_000);
const fyStart = NOW.getUTCMonth() >= 3 ? NOW.getUTCFullYear() : NOW.getUTCFullYear() - 1;
const created = new Date(Date.UTC(fyStart, 6, 10));

const task = (over: Record<string, unknown>) => ({
  id: Math.random().toString(),
  title: 't',
  department_id: SALES,
  assigned_to_id: 'u1',
  status: 'IN_PROGRESS',
  priority: 'MEDIUM',
  due_date: future,
  created_at: created,
  completed_at: null,
  ...over,
});

function build(scope: DepartmentScope, tasks: unknown[]) {
  const departments = [
    { id: SALES, name: 'Sales', sort_order: 1 },
    { id: STORES, name: 'Stores', sort_order: 2 },
    { id: DM, name: 'Digital Marketing', sort_order: 3 },
  ].filter((d) => scope.unrestricted || scope.departmentIds.includes(d.id));
  const prisma = {
    departments: { findMany: vi.fn(async () => departments) },
    users: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === 'in-stores' ? { department_id: STORES } : where.id === 'in-sales' ? { department_id: SALES } : null,
      ),
      groupBy: vi.fn(async () => [{ department_id: SALES, _count: 4 }]),
      count: vi.fn(async () => 4),
      findMany: vi.fn(async () => [{ id: 'u1', full_name: 'Asha' }]),
    },
    tasks: {
      aggregate: vi.fn(async () => ({ _min: { created_at: created } })),
      findMany: vi.fn(async (_q: unknown) => tasks),
      count: vi.fn(async () => 0),
    },
    self_actions: { groupBy: vi.fn(async () => []) },
    performance_scores: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
    task_requests: { count: vi.fn(async () => 2) },
    task_transfers: { count: vi.fn(async () => 1) },
    task_escalations: { count: vi.fn(async () => 0) },
    audit_logs: { findMany: vi.fn(async () => []) },
  };
  const service = new DashboardAnalyticsService(
    prisma as never,
    { resolveDepartmentScope: vi.fn(async () => scope) } as never,
    {
      analytics: vi.fn(async () => ({
        overview: { active: 0, measured: 0, meeting: 0, below: 0, averageAchievement: null },
        byDepartment: [],
        trend: [],
        attention: [],
      })),
    } as never,
  );
  return { service, prisma };
}

const everyone: DepartmentScope = { unrestricted: true, departmentIds: [] };
const salesOnly: DepartmentScope = { unrestricted: false, departmentIds: [SALES] };

describe('dashboard analytics scope', () => {
  it('refuses a department outside a HOD scope instead of returning an empty page', async () => {
    const { service } = build(salesOnly, []);
    await expect(service.analytics({ department_id: STORES }, caller(role_enum.HOD))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('refuses an employee from another department', async () => {
    const { service } = build(salesOnly, []);
    await expect(service.analytics({ employee_id: 'in-stores' }, caller(role_enum.HOD))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.analytics({ employee_id: 'in-sales' }, caller(role_enum.HOD))).resolves.toBeDefined();
  });

  it('reads tasks only from the callers departments', async () => {
    const { service, prisma } = build(salesOnly, []);
    await service.analytics({}, caller(role_enum.HOD));
    const where = (prisma.tasks.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }).where;
    expect(where.department_id).toEqual({ in: [SALES] });
  });

  it('keeps Digital Marketing out for MD, EA and PA', async () => {
    const { service, prisma } = build(everyone, []);
    const result = await service.analytics({}, caller(role_enum.EA));
    expect(result.departments.map((d) => d.id)).not.toContain(DM);
    const where = (prisma.tasks.findMany.mock.calls[0]![0] as { where: { department_id: { in: string[] } } }).where;
    expect(where.department_id.in).not.toContain(DM);
    await expect(service.analytics({ department_id: DM }, caller(role_enum.EA))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('dashboard analytics numbers', () => {
  const rows = [
    task({ status: 'COMPLETED', completed_at: past }),
    task({ status: 'HOD_VERIFIED', completed_at: past }),
    task({ status: 'IN_PROGRESS', due_date: future }),
    task({ status: 'ASSIGNED', due_date: past }),
    task({ status: 'REJECTED' }),
    task({ department_id: STORES, status: 'COMPLETED', completed_at: past }),
  ];

  it('counts every task exactly once, and rejected work does not lower the rate', async () => {
    const { service } = build(everyone, rows);
    const { overview } = await service.analytics({}, caller(role_enum.MD));
    expect(overview).toMatchObject({ assigned: 6, completed: 3, pending: 1, overdue: 1, rejected: 1, completionRate: 60 });
  });

  it('adds up across departments to the organisation total', async () => {
    const { service } = build(everyone, rows);
    const result = await service.analytics({}, caller(role_enum.MD));
    expect(result.departmentTable.reduce((sum, d) => sum + d.assigned, 0)).toBe(result.overview.assigned);
  });

  it('narrows every figure with the status filter', async () => {
    const { service } = build(everyone, rows);
    const { overview } = await service.analytics({ status: 'overdue' }, caller(role_enum.MD));
    expect(overview).toMatchObject({ assigned: 1, overdue: 1, completed: 0 });
  });

  it('reports no rate rather than zero when there is nothing to rate', async () => {
    const { service } = build(everyone, []);
    const { overview } = await service.analytics({}, caller(role_enum.MD));
    expect(overview.completionRate).toBeNull();
  });

  it('buckets overdue tasks by age', async () => {
    const { service } = build(everyone, rows);
    const { execution } = await service.analytics({}, caller(role_enum.MD));
    expect(execution.ageing.find((b) => b.label === '8-30 days')?.count).toBe(1);
  });
});

describe('dashboard analytics shared filters', () => {
  it('refuses an employee who is not in the selected department', async () => {
    const { service } = build(everyone, []);
    await expect(
      service.analytics({ department_id: SALES, employee_id: 'in-stores' }, caller(role_enum.MD)),
    ).rejects.toThrow(/not in the selected department/);
  });

  it('takes a custom range, inclusive of the last day, in place of the financial year', async () => {
    const { service, prisma } = build(everyone, []);
    const result = await service.analytics({ from: '2026-05-01', to: '2026-05-31' }, caller(role_enum.MD));
    const where = (prisma.tasks.findMany.mock.calls[0]![0] as { where: { created_at: { gte: Date; lt: Date } } }).where;
    expect(where.created_at.gte.toISOString()).toBe('2026-05-01T00:00:00.000Z');
    expect(where.created_at.lt.toISOString()).toBe('2026-06-01T00:00:00.000Z');
    expect(result.execution.monthly.length).toBeGreaterThan(0);
  });

  it('rejects a half range, a backwards range and an enormous range', async () => {
    const { service } = build(everyone, []);
    await expect(service.analytics({ from: '2026-05-01' }, caller(role_enum.MD))).rejects.toThrow(/both from and to/);
    await expect(service.analytics({ from: '2026-06-01', to: '2026-05-01' }, caller(role_enum.MD))).rejects.toThrow(/ends before/);
    await expect(service.analytics({ from: '2010-01-01', to: '2026-05-01' }, caller(role_enum.MD))).rejects.toThrow(/at most/);
  });

  it('filters tasks by priority together with the other filters', async () => {
    const { service, prisma } = build(everyone, []);
    await service.analytics({ priority: 'HIGH', department_id: SALES }, caller(role_enum.MD));
    const where = (prisma.tasks.findMany.mock.calls[0]![0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ priority: 'HIGH', department_id: { in: [SALES] } });
  });
});
