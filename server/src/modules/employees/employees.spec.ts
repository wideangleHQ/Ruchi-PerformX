import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { EmployeesService } from './employees.service';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { DepartmentScope } from '../../common/types/department-scope.type';

const SALES = 'sales';
const STORES = 'stores';

const caller = (sub: string, role: role_enum): JwtPayload => ({
  sub,
  role,
  username: sub,
  departmentId: null,
  departmentIds: [],
  canAccessCareerHR: false,
});

const target = (over: Record<string, unknown> = {}) => ({
  id: 'emp-1',
  full_name: 'Asha Rao',
  username: 'asha',
  email: 'asha@x.com',
  mobile_number: null,
  personnel_number: 'EMP-1',
  role: 'EMPLOYEE',
  is_active: true,
  joined_on: null,
  created_at: new Date('2026-01-01'),
  reporting_to_id: null,
  department_id: SALES,
  departments: { id: SALES, name: 'Sales' },
  ...over,
});

function build(scope: DepartmentScope, row: unknown = target()) {
  const prisma = {
    users: {
      findFirst: vi.fn(async () => row),
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async (_q: unknown) => []),
      count: vi.fn(async (_q: unknown) => 0),
      groupBy: vi.fn(async () => []),
    },
    tasks: {
      groupBy: vi.fn(async () => [
        { status: 'COMPLETED', _count: 6 },
        { status: 'IN_PROGRESS', _count: 3 },
        { status: 'REJECTED', _count: 1 },
      ]),
      count: vi.fn(async () => 1),
      findMany: vi.fn(async () => []),
    },
    self_actions: { findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
    performance_scores: { groupBy: vi.fn(async () => []) },
  };
  const scoring = {
    getDetailedScoreProfile: vi.fn(async () => ({ atScore: { score: 80 }, psScore: { ps_score: 70 } })),
    getEmployeeScoreTrend: vi.fn(async () => ({ trend: [{ month: 11, year: 2026, hasScore: false, points: null }] })),
  };
  const service = new EmployeesService(
    prisma as never,
    { resolveDepartmentScope: vi.fn(async () => scope) } as never,
    scoring as never,
    { analytics: vi.fn(async () => ({ overview: {}, trend: [], remarks: [] })) } as never,
  );
  return { service, prisma, scoring };
}

const everyone: DepartmentScope = { unrestricted: true, departmentIds: [] };
const salesOnly: DepartmentScope = { unrestricted: false, departmentIds: [SALES] };

describe('EmployeesService.profile access', () => {
  it('lets MD, EA and PA open anyone', async () => {
    for (const role of [role_enum.MD, role_enum.EA, role_enum.PA]) {
      const { service } = build(everyone);
      await expect(service.profile('emp-1', {}, caller('boss', role))).resolves.toMatchObject({
        overview: { id: 'emp-1' },
      });
    }
  });

  it('lets a HOD open their own department and refuses another', async () => {
    const inside = build(salesOnly);
    await expect(inside.service.profile('emp-1', {}, caller('hod', role_enum.HOD))).resolves.toBeDefined();

    const outside = build(salesOnly, target({ department_id: STORES, departments: { id: STORES, name: 'Stores' } }));
    await expect(outside.service.profile('emp-1', {}, caller('hod', role_enum.HOD))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('lets an EMPLOYEE open only their own profile', async () => {
    const own = build(salesOnly);
    await expect(own.service.profile('emp-1', {}, caller('emp-1', role_enum.EMPLOYEE))).resolves.toBeDefined();

    const other = build(salesOnly);
    await expect(other.service.profile('emp-1', {}, caller('emp-2', role_enum.EMPLOYEE))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('does not grant a person with no department a profile by role alone', async () => {
    const { service } = build({ unrestricted: false, departmentIds: [SALES] }, target({ department_id: null, departments: null }));
    await expect(service.profile('emp-1', {}, caller('hod', role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('404s an unknown employee', async () => {
    const { service } = build(everyone, null);
    await expect(service.profile('x', {}, caller('md', role_enum.MD))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('never returns credentials or tokens', async () => {
    const { service } = build(everyone);
    const body = JSON.stringify(await service.profile('emp-1', {}, caller('md', role_enum.MD)));
    expect(body).not.toMatch(/password|token|hash/i);
  });

  it('withholds Digital Marketing performance from MD, EA and PA but keeps the identity', async () => {
    const dm = target({ department_id: 'dm', departments: { id: 'dm', name: 'Digital Marketing' } });
    const { service, scoring } = build(everyone, dm);
    const result = await service.profile('emp-1', {}, caller('md', role_enum.MD));
    expect(result).toMatchObject({ performanceRestricted: true, overview: { fullName: 'Asha Rao' } });
    expect(scoring.getDetailedScoreProfile).not.toHaveBeenCalled();
  });
});

describe('EmployeesService.profile numbers', () => {
  it('derives task counts and the completion rate from the task rows, rejected excluded', async () => {
    const { service } = build(everyone);
    const result = await service.profile('emp-1', {}, caller('md', role_enum.MD));
    if (!('tasks' in result)) throw new Error('expected performance');
    // 10 tasks: 6 done, 3 open (1 of them overdue), 1 rejected
    expect(result.tasks).toMatchObject({
      total: 10,
      completed: 6,
      overdue: 1,
      pending: 2,
      rejected: 1,
      completionRate: 66.7,
      onTimeRate: null,
      avgDaysToComplete: null,
    });
  });

  it('reports no rate rather than zero when there are no tasks', async () => {
    const { service, prisma } = build(everyone);
    prisma.tasks.groupBy.mockResolvedValueOnce([] as never);
    const result = await service.profile('emp-1', {}, caller('md', role_enum.MD));
    if (!('tasks' in result)) throw new Error('expected performance');
    expect(result.tasks.completionRate).toBeNull();
  });
});

describe('EmployeesService directory', () => {
  it('holds a HOD to their department whatever the filter asks for', async () => {
    const { service, prisma } = build(salesOnly);
    await service.list({ department_id: STORES }, caller('hod', role_enum.HOD));
    const where = JSON.stringify((prisma.users.findMany.mock.calls[0]![0] as { where: unknown }).where);
    expect(where).toContain(`"department_id":{"in":["${SALES}"]}`);
    expect(where).toContain(`"department_id":"${STORES}"`); // ANDed, so the intersection is empty
  });

  it('searches name, username and personnel number, and pages on the server', async () => {
    const { service, prisma } = build(everyone);
    await service.list({ q: ' EMP-9 ', page: 3, limit: 10 }, caller('md', role_enum.MD));
    const query = prisma.users.findMany.mock.calls[0]![0] as { skip: number; take: number; where: unknown };
    expect([query.skip, query.take]).toEqual([20, 10]);
    expect(JSON.stringify(query.where)).toContain('"personnel_number":{"contains":"EMP-9"');
  });

  it('excludes vendors and unapproved sign-ups from every count', async () => {
    const { service, prisma } = build(everyone);
    await service.summary(caller('md', role_enum.MD));
    const where = (prisma.users.count.mock.calls[0]![0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ deleted_at: null, pending_approval: false, role: { not: 'VENDOR' } });
  });
});
