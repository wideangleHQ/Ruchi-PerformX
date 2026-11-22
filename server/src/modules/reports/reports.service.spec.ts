import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { ReportsService, workingDays } from './reports.service';
import { resolvePeriod } from '../../common/helpers/report-scope.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { DepartmentScope } from '../../common/types/department-scope.type';

const SALES = 'sales';
const STORES = 'stores';
const DM = 'dm';

const who = (role: role_enum, sub = 'u1'): JwtPayload => ({
  sub, role, username: sub, departmentId: null, departmentIds: [], canAccessCareerHR: false,
});

function build(scope: DepartmentScope, opts: { kpiItems?: unknown[] } = {}) {
  const departments = [
    { id: SALES, name: 'Sales' },
    { id: STORES, name: 'Stores' },
    { id: DM, name: 'Digital Marketing' },
  ].filter((d) => scope.unrestricted || scope.departmentIds.includes(d.id));
  const prisma = {
    departments: { findMany: vi.fn(async () => departments) },
    users: {
      findUnique: vi.fn(async () => ({ full_name: 'Meera' })),
      findMany: vi.fn(async (_q: unknown) => [{ id: 'e1', full_name: 'Asha', personnel_number: 'EMP-1', role: 'EMPLOYEE', departments: { name: 'Sales' } }]),
      count: vi.fn(async () => 1),
    },
    tasks: { groupBy: vi.fn(async (q: { by: string[] }) => (q.by.length === 2 ? [{ assigned_to_id: 'e1', status: 'COMPLETED', _count: 3 }, { assigned_to_id: 'e1', status: 'ASSIGNED', _count: 1 }] : [])), findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    performance_scores: { findMany: vi.fn(async () => []) },
    self_actions: { findMany: vi.fn(async () => []) },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
  };
  const dashboard = { analytics: vi.fn(async () => ({ departmentTable: [{ name: 'Sales', employees: 4, assigned: 5, completed: 2, pending: 0, overdue: 3, completionRate: 40, kpiCount: 0, kpiAchievement: null }], overview: { employees: 4, assigned: 5, completed: 2, overdue: 3, completionRate: 40 } })) };
  const kpis = {
    list: vi.fn(async () => ({ items: opts.kpiItems ?? [], total: (opts.kpiItems ?? []).length, page: 1, limit: 100 })),
    analytics: vi.fn(async () => ({ overview: { active: 0, measured: 0, meeting: 0, below: 0, averageAchievement: null } })),
  };
  const tasks = { findAll: vi.fn(async (_q: unknown, _u: unknown) => ({ data: [], total: 0 })) };
  const leave = { findOthers: vi.fn(async () => ({ items: [], total: 0 })), listBalances: vi.fn(async (_q: unknown, _u: unknown) => ({ items: [], total: 0 })), findPending: vi.fn(async () => ({ items: [] })) };
  const audit = { search: vi.fn(async () => ({ data: [], total: 0 })) };
  const service = new ReportsService(
    prisma as never,
    { resolveDepartmentScope: vi.fn(async () => scope) } as never,
    dashboard as never,
    kpis as never,
    tasks as never,
    leave as never,
    audit as never,
  );
  return { service, prisma, dashboard, kpis, tasks, leave, audit };
}

const everyone: DepartmentScope = { unrestricted: true, departmentIds: [] };
const salesOnly: DepartmentScope = { unrestricted: false, departmentIds: [SALES] };

describe('resolvePeriod', () => {
  it('is the financial year, with a month narrowing it and a custom range beating both', () => {
    expect(resolvePeriod({ fy: 2026 })).toMatchObject({ from: '2026-04-01', to: '2027-03-31' });
    expect(resolvePeriod({ fy: 2026, month: 2 })).toMatchObject({ from: '2027-02-01', to: '2027-02-28' });
    expect(resolvePeriod({ fy: 2026, month: 2, from: '2026-06-10', to: '2026-06-20' })).toMatchObject({ from: '2026-06-10', to: '2026-06-20' });
  });

  it('defaults to the current financial year and refuses half, backwards and huge ranges', () => {
    expect(resolvePeriod({}, new Date('2026-11-21T00:00:00Z')).fy).toBe(2026);
    expect(resolvePeriod({}, new Date('2027-02-01T00:00:00Z')).fy).toBe(2026);
    expect(() => resolvePeriod({ from: '2026-05-01' })).toThrow(/both/);
    expect(() => resolvePeriod({ from: '2026-06-01', to: '2026-05-01' })).toThrow(/before/);
    expect(() => resolvePeriod({ from: '2010-01-01', to: '2026-05-01' })).toThrow(/two years/);
  });
});

describe('reports scope', () => {
  it('refuses a department outside the callers scope, as the screens do', async () => {
    const { service } = build(salesOnly);
    await expect(service.preview('employees', { department_id: STORES }, who(role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses Digital Marketing to MD, EA and PA', async () => {
    const { service } = build(everyone);
    await expect(service.preview('tasks', { department_id: DM }, who(role_enum.EA))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects an impossible period with a 400', async () => {
    const { service } = build(everyone);
    await expect(service.preview('tasks', { from: '2026-06-01', to: '2026-05-01' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reads employees only from the callers departments, a page at a time', async () => {
    const { service, prisma } = build(salesOnly);
    await service.preview('employees', {}, who(role_enum.HOD), 3, 10);
    const query = prisma.users.findMany.mock.calls[0]![0] as unknown as { where: Record<string, unknown>; skip: number; take: number };
    expect(query.where.department_id).toEqual({ in: [SALES] });
    expect([query.skip, query.take]).toEqual([20, 10]);
  });

  it('sends the task list the departments the dashboard counted, so the two agree', async () => {
    const { service, tasks } = build(everyone);
    await service.preview('tasks', { state: 'overdue', priority: 'HIGH' }, who(role_enum.EA));
    const filter = tasks.findAll.mock.calls[0]![0] as unknown as Record<string, unknown>;
    expect(filter.ownerDepartmentIds).toEqual([SALES, STORES]);
    expect(filter).toMatchObject({ state: 'overdue', priority: 'HIGH' });
  });

  it('leaves leave scoping to the leave service and forces FY 2026', async () => {
    const { service, leave } = build(everyone);
    await service.preview('leave-balances', {}, who(role_enum.MD));
    expect(leave.listBalances.mock.calls[0]![0]).toMatchObject({ year: 2026 });
  });
});

describe('reports numbers', () => {
  it('derives employee task counts from grouped task rows with no per-employee queries', async () => {
    const { service, prisma } = build(everyone);
    const page = await service.preview('employees', {}, who(role_enum.MD));
    expect(page.rows[0]).toMatchObject({ employee: 'Asha', assigned: 4, completed: 3, pending: 1, overdue: 0, rate: 75 });
    expect(prisma.tasks.groupBy).toHaveBeenCalledTimes(2);
  });

  it('reports no latest score rather than zero when none is stored', async () => {
    const { service } = build(everyone);
    const page = await service.preview('employees', {}, who(role_enum.MD));
    expect(page.rows[0]!.points).toBeNull();
  });

  it('counts working days without Sundays', () => {
    expect(workingDays(new Date('2026-08-03T00:00:00Z'), new Date('2026-08-10T00:00:00Z'))).toBe(6);
  });

  it('states the filters it ran with', async () => {
    const { service } = build(everyone);
    const page = await service.preview('organization', { department_id: SALES, priority: 'HIGH' }, who(role_enum.MD));
    expect(page.filters).toEqual(['Department: Sales', 'Priority: high']);
    expect(page.rows[0]).toMatchObject({ department: 'Sales', overdue: 3 });
  });
});

describe('reports export', () => {
  it('builds each format, and writes who exported what to the audit log', async () => {
    for (const [format, magic] of [['csv', 'Employee'], ['xlsx', 'PK'], ['pdf', '%PDF']] as const) {
      const { service, prisma } = build(everyone);
      const file = await service.export('employees', format, {}, who(role_enum.MD));
      expect(file.body.subarray(format === 'csv' ? 1 : 0).toString('latin1')).toContain(magic);
      expect(file.filename).toMatch(new RegExp(`^ruchi-employees-\\d{8}\\.${format}$`));
      const logged = (prisma.audit_logs.create.mock.calls[0]![0] as { data: Record<string, string> }).data;
      expect(logged.action).toBe('REPORT_EXPORTED');
      expect(logged.entity).toBe('report');
      expect(JSON.parse(logged.new_value!)).toMatchObject({ report: 'employees', format, rows: 1 });
    }
  });

  it('refuses to export what the preview would refuse, and logs nothing', async () => {
    const { service, prisma } = build(salesOnly);
    await expect(service.export('employees', 'csv', { department_id: STORES }, who(role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });

  it('walks pages until it has them all, then stops', async () => {
    const { service, prisma } = build(everyone);
    prisma.users.count.mockResolvedValue(230);
    prisma.users.findMany.mockImplementation((async (q: { skip: number; take: number }) =>
      Array.from({ length: Math.max(0, Math.min(q.take, 230 - q.skip)) }, (_, i) => ({ id: `e${q.skip + i}`, full_name: 'P', personnel_number: null, role: 'EMPLOYEE', departments: null }))) as never);
    await service.export('employees', 'csv', {}, who(role_enum.MD));
    expect(prisma.users.findMany).toHaveBeenCalledTimes(3);
  });
});
