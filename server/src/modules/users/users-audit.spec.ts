import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { UsersService } from './users.service';
import { JwtPayload } from '../../common/types/jwt-payload.type';

const who = (role: role_enum, sub = 'mgr'): JwtPayload => ({
  sub, role, username: sub, departmentId: null, departmentIds: ['sales'], canAccessCareerHR: false,
});

function build(target: Record<string, unknown>) {
  const prisma: Record<string, unknown> = {
    users: {
      findUnique: vi.fn(async (_q: unknown) => ({ id: 'u9', ...target })),
      update: vi.fn(async (_q: unknown) => ({})),
      count: vi.fn(async () => 0),
    },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
  };
  prisma.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  const service = new UsersService(prisma as never, {} as never, { disconnectUser: () => {} } as never);
  return { service, prisma: prisma as { users: { update: ReturnType<typeof vi.fn> }; audit_logs: { create: ReturnType<typeof vi.fn> } } };
}

const pending = { role: 'EMPLOYEE', department_id: 'sales', is_active: false, pending_approval: true, deleted_at: null, can_access_career_hr: false };
const rows = (p: ReturnType<typeof build>['prisma']) => p.audit_logs.create.mock.calls.map(([q]) => (q as { data: Record<string, string> }).data);

describe('account decisions leave a trail', () => {
  it('records who approved a registration, and what the account became', async () => {
    const { service, prisma } = build(pending);
    await service.approve('u9', who(role_enum.MD));
    expect(rows(prisma)[0]).toMatchObject({ user_id: 'mgr', action: 'USER_APPROVED', entity: 'users', entity_id: 'u9' });
    expect(JSON.parse(rows(prisma)[0]!.new_value!)).toMatchObject({ is_active: true, role: 'EMPLOYEE' });
  });

  it('records a rejection, and writes nothing for a HOD acting outside their department', async () => {
    const ok = build(pending);
    await ok.service.reject('u9', who(role_enum.MD));
    expect(rows(ok.prisma)[0]!.action).toBe('USER_REJECTED');

    const other = build({ ...pending, department_id: 'stores' });
    await expect(other.service.reject('u9', who(role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
    expect(other.prisma.audit_logs.create).not.toHaveBeenCalled();
    expect(other.prisma.users.update).not.toHaveBeenCalled();
  });

  it('records removal, and never anything that looks like a credential', async () => {
    const { service, prisma } = build({ ...pending, pending_approval: false, is_active: true });
    await service.remove('u9', who(role_enum.ADMIN, 'admin'));
    expect(rows(prisma)[0]).toMatchObject({ user_id: 'admin', action: 'USER_DELETED' });
    expect(JSON.stringify(rows(prisma))).not.toMatch(/password|hash|token/i);
  });
});
