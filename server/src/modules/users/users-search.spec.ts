import { describe, expect, it, vi } from 'vitest';

import { ForbiddenException } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { UsersService } from './users.service';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { DepartmentScope } from '../../common/types/department-scope.type';

const caller = (role: role_enum): JwtPayload => ({
  sub: 'caller',
  role,
  username: 'caller',
  departmentId: null,
  departmentIds: [],
  canAccessCareerHR: false,
});
const everyone: DepartmentScope = { unrestricted: true, departmentIds: [] };

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  username: id,
  full_name: `Person ${id}`,
  email: `${id}@x.com`,
  role: 'EMPLOYEE',
  is_active: true,
  pending_approval: false,
  department_id: 'd1',
  departments: { id: 'd1', name: 'Sales' },
  personnel_number: null,
  reporting_to_id: null,
  created_at: new Date('2026-01-01'),
  ...over,
});

function build(users: unknown[], managers: unknown[] = [], scope: DepartmentScope = everyone) {
  const findMany = vi
    .fn()
    .mockResolvedValueOnce(users)
    .mockResolvedValueOnce(managers);
  const service = new UsersService(
    { users: { findMany } } as never,
    { resolveDepartmentScope: vi.fn(async () => scope) } as never,
    {} as never);
  return { service, findMany };
}

describe('UsersService.findAll search', () => {
  it('searches name, username, email and personnel number, and caps the result', async () => {
    const { service, findMany } = build([]);
    await service.findAll(caller(role_enum.MD), true, ' EMP-0042 ', 20);
    const query = findMany.mock.calls[0]![0];
    expect(query.take).toBe(20);
    expect(query.where.OR).toEqual([
      { full_name: { contains: 'EMP-0042', mode: 'insensitive' } },
      { username: { contains: 'EMP-0042', mode: 'insensitive' } },
      { email: { contains: 'EMP-0042', mode: 'insensitive' } },
      { personnel_number: { contains: 'EMP-0042', mode: 'insensitive' } },
    ]);
  });

  it('applies no search filter without a term', async () => {
    const { service, findMany } = build([]);
    await service.findAll(caller(role_enum.MD), false);
    expect(findMany.mock.calls[0]![0].where).toEqual({ deleted_at: null });
  });

  it('returns the uuid, personnel number and reporting manager name', async () => {
    const { service } = build(
      [row('u1', { personnel_number: 'EMP-1', reporting_to_id: 'm1' })],
      [{ id: 'm1', full_name: 'Meera Manager' }],
    );
    const [first] = await service.findAll(caller(role_enum.MD));
    expect(first).toMatchObject({
      id: 'u1',
      personnelNumber: 'EMP-1',
      reportingToId: 'm1',
      reportingToName: 'Meera Manager',
    });
  });

  it('keeps an EMPLOYEE inside their own department', async () => {
    const { service, findMany } = build([], [], { unrestricted: false, departmentIds: ['d1'] });
    await service.findAll(caller(role_enum.EMPLOYEE));
    expect(findMany.mock.calls[0]![0].where).toMatchObject({ department_id: { in: ['d1'] } });
  });

  it('returns an EMPLOYEE only directory fields, not email, username or account flags', async () => {
    const { service } = build([row('u1', { personnel_number: 'EMP-1' })], [], {
      unrestricted: false,
      departmentIds: ['d1'],
    });
    const [entry] = await service.findAll(caller(role_enum.EMPLOYEE));
    expect(Object.keys(entry!).sort()).toEqual(
      ['department', 'departmentId', 'fullName', 'id', 'personnelNumber', 'reportingToName', 'role'].sort(),
    );
  });

  it('lets HR search company-wide without a department filter', async () => {
    const { service, findMany } = build([], [], { unrestricted: false, departmentIds: [] });
    await service.findAll(caller(role_enum.HR));
    expect(findMany.mock.calls[0]![0].where).toEqual({ deleted_at: null });
  });
});

describe('UsersService.findByDepartment', () => {
  it('refuses a department outside the callers scope', async () => {
    const { service } = build([], [], { unrestricted: false, departmentIds: ['d1'] });
    await expect(service.findByDepartment('d2', caller(role_enum.HOD))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('UsersService.findAll department filter', () => {
  it('is ANDed with the callers scope, never replacing it', async () => {
    const { service, findMany } = build([], [], { unrestricted: false, departmentIds: ['d1'] });
    await service.findAll(caller(role_enum.HOD), true, undefined, undefined, 'd2');
    const where = findMany.mock.calls[0]![0].where;
    expect(where.department_id).toEqual({ in: ['d1'] });
    expect(where.AND).toEqual([{ department_id: 'd2' }]);
  });
});
