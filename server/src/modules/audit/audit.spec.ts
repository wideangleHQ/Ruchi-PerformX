import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { AuditService } from './audit.service';
import { scrub, writeAudit } from '../../common/helpers/audit.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { DepartmentScope } from '../../common/types/department-scope.type';

const who = (role: role_enum, sub = 'u1'): JwtPayload => ({
  sub, role, username: sub, departmentId: null, departmentIds: [], canAccessCareerHR: false,
});

function build(scope: DepartmentScope, rows: unknown[] = []) {
  const departments = [
    { id: 'sales', name: 'Sales' },
    { id: 'stores', name: 'Stores' },
    { id: 'dm', name: 'Digital Marketing' },
  ].filter((d) => scope.unrestricted || scope.departmentIds.includes(d.id));
  const prisma = {
    departments: { findMany: vi.fn(async () => departments) },
    audit_logs: {
      findMany: vi.fn(async (_q: unknown) => rows),
      count: vi.fn(async (_q: unknown) => rows.length),
    },
  };
  const service = new AuditService(prisma as never, { resolveDepartmentScope: vi.fn(async () => scope) } as never);
  return { service, prisma };
}

const whereText = (prisma: ReturnType<typeof build>['prisma']) =>
  JSON.stringify((prisma.audit_logs.findMany.mock.calls[0]![0] as { where: unknown }).where);

const everyone: DepartmentScope = { unrestricted: true, departmentIds: [] };
const salesOnly: DepartmentScope = { unrestricted: false, departmentIds: ['sales'] };

describe('writeAudit', () => {
  it('keeps the reason, description and source inside the new value, and the before value apart', async () => {
    const create = vi.fn(async (_a: unknown) => ({}));
    await writeAudit({ audit_logs: { create } } as never, {
      userId: 'u', action: 'KPI_REVISED', entity: 'kpi', entityId: 'k',
      before: { target: 10 }, after: { target: 12 }, reason: 'Market moved', description: 'Target revised', source: 'api',
    });
    const data = (create.mock.calls[0]![0] as { data: Record<string, string> }).data;
    expect(JSON.parse(data.new_value!)).toEqual({ target: 12, reason: 'Market moved', description: 'Target revised', source: 'api' });
    expect(JSON.parse(data.old_value!)).toEqual({ target: 10 });
  });

  it('never writes a credential, at any depth', () => {
    expect(scrub({ name: 'A', password: 'x', nested: { api_token: 'y', ok: 1 }, list: [{ secret: 1, fine: 2 }], new_password_hash: 'z' })).toEqual({
      name: 'A', nested: { ok: 1 }, list: [{ fine: 2 }],
    });
  });

  it('writes dates and decimals as plain values', () => {
    expect(scrub({ at: new Date('2026-01-01T00:00:00Z'), amount: { toJSON: () => '20' } })).toEqual({ at: '2026-01-01T00:00:00.000Z', amount: '20' });
  });

  it('lets a failed write fail the change instead of hiding it', async () => {
    const create = vi.fn(async () => { throw new Error('db down'); });
    await expect(writeAudit({ audit_logs: { create } } as never, { userId: 'u', action: 'A', entity: 'e', entityId: 'x' })).rejects.toThrow('db down');
  });
});

describe('AuditService.search scope', () => {
  it('shows an employee only their own actions, whatever they ask for', async () => {
    const { service, prisma } = build(salesOnly);
    await service.search({ user_id: 'someone-else' }, who(role_enum.EMPLOYEE, 'me'));
    const text = whereText(prisma);
    expect(text).toContain('"user_id":"me"');
    expect(prisma.departments.findMany).not.toHaveBeenCalled();
  });

  it('holds a HOD to the departments of the people who acted, and refuses another department', async () => {
    const { service, prisma } = build(salesOnly);
    await service.search({}, who(role_enum.HOD));
    expect(whereText(prisma)).toContain('"department_id":{"in":["sales"]}');
    await expect(service.search({ department_id: 'stores' }, who(role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('leaves Digital Marketing actors out for MD, EA and PA, and refuses that department', async () => {
    const { service, prisma } = build(everyone);
    await service.search({}, who(role_enum.EA));
    expect(whereText(prisma)).not.toContain('"dm"');
    await expect(service.search({ department_id: 'dm' }, who(role_enum.PA))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('leaves out the read-only score views unless asked', async () => {
    const { service, prisma } = build(everyone);
    await service.search({}, who(role_enum.MD));
    expect(whereText(prisma)).toContain('"startsWith":"VIEW_"');
    const again = build(everyone);
    await again.service.search({ include_reads: true }, who(role_enum.MD));
    expect(whereText(again.prisma)).not.toContain('VIEW_');
  });

  it('combines record, action, module, range and search text', async () => {
    const { service, prisma } = build(everyone);
    await service.search(
      { entity: 'kpi', entity_id: '11111111-1111-4111-8111-111111111111', action: 'KPI_REVISED', module: 'Leave', from: '2026-05-01', to: '2026-05-31', q: 'asha', page: 2, limit: 10 },
      who(role_enum.MD),
    );
    const text = whereText(prisma);
    for (const piece of ['"entity":"kpi"', '"entity_id":"11111111-1111-4111-8111-111111111111"', '"action":"KPI_REVISED"', '"entity":{"in":["leave"]}', '"contains":"asha"', '2026-06-01T00:00:00.000Z']) {
      expect(text).toContain(piece);
    }
    expect(prisma.audit_logs.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 10, take: 10 }));
  });
});

describe('AuditService.search output', () => {
  it('returns the actor, module, before and after, and splits the reason out of the changes', async () => {
    const row = {
      id: 'a1', action: 'KPI_STATUS_CHANGED', entity: 'kpi', entity_id: 'k1', created_at: new Date('2026-11-01T00:00:00Z'),
      old_value: JSON.stringify({ status: 'PENDING_APPROVAL' }),
      new_value: JSON.stringify({ status: 'DRAFT', reason: 'Add the evidence', description: 'Returned for correction' }),
      users: { id: 'u', full_name: 'Meera', role: 'HOD', departments: { id: 'sales', name: 'Sales' } },
    };
    const { service } = build(everyone, [row]);
    const result = await service.search({}, who(role_enum.MD));
    expect(result.data[0]).toMatchObject({
      module: 'KPI', reason: 'Add the evidence', description: 'Returned for correction',
      before: { status: 'PENDING_APPROVAL' }, after: { status: 'DRAFT' },
      actor: { name: 'Meera', role: 'HOD', department: 'Sales' },
    });
  });

  it('keeps an unparseable old value readable instead of failing the page', async () => {
    const row = { id: 'a', action: 'X', entity: 'tasks', entity_id: 'e', created_at: new Date(), old_value: 'plain text', new_value: null, users: { id: 'u', full_name: 'A', role: 'MD', departments: null } };
    const { service } = build(everyone, [row]);
    const result = await service.search({}, who(role_enum.MD));
    expect(result.data[0]!.before).toEqual({ value: 'plain text' });
  });
});
