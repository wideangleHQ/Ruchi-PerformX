import { describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { role_enum } from '@prisma/client';
import * as bcrypt from 'bcrypt';

import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { AuthService } from '../auth/auth.service';
import { AdminResetPasswordDto } from './dto/admin-reset-password.dto';
import { canResetPassword } from './password-reset.policy';
import { JwtAuthGuard } from '../../common/gaurds/jwt-auth.guard';
import { RolesGuard } from '../../common/gaurds/roles.guard';
import { JwtPayload } from '../../common/types/jwt-payload.type';

const PASSWORD = 'Fresh-Passw0rd!';

type Account = {
  id: string;
  username: string;
  email: string;
  role: role_enum;
  password_hash: string;
  password_changed_at: Date | null;
  is_active: boolean;
  pending_approval: boolean;
  deleted_at: Date | null;
  departments: { name: string } | null;
};

const account = (id: string, role: role_enum, extra: Partial<Account> = {}): Account => ({
  id,
  username: id,
  email: `${id}@x.test`,
  role,
  password_hash: bcrypt.hashSync('Old-Passw0rd!', 4),
  password_changed_at: null,
  is_active: true,
  pending_approval: false,
  deleted_at: null,
  departments: { name: 'Sales' },
  ...extra,
});

const who = (sub: string, role: role_enum): JwtPayload => ({
  sub,
  role,
  username: sub,
  departmentId: null,
  departmentIds: [],
  canAccessCareerHR: false,
});

function build() {
  const accounts = new Map(
    [
      account('emp', role_enum.EMPLOYEE),
      account('emp2', role_enum.EMPLOYEE),
      account('gone', role_enum.EMPLOYEE, { deleted_at: new Date() }),
      account('off', role_enum.EMPLOYEE, { is_active: false }),
      account('dm', role_enum.EMPLOYEE, { departments: { name: 'Digital Marketing' } }),
      account('boss', role_enum.MD),
      account('admin', role_enum.ADMIN),
      account('ea', role_enum.EA),
      account('pa', role_enum.PA),
    ].map((a) => [a.id, a]),
  );
  const audit: { action: string; new_value: string; user_id: string }[] = [];
  const prisma = {
    users: {
      findUnique: vi.fn(async ({ where }: { where: { id?: string; username?: string } }) =>
        accounts.get(where.id ?? where.username ?? '') ?? null,
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Account> }) => {
        Object.assign(accounts.get(where.id)!, data);
      }),
    },
    passwordResetRequest: { updateMany: vi.fn(async () => ({})) },
    otpVerification: { updateMany: vi.fn(async () => ({})) },
    audit_logs: {
      create: vi.fn(async ({ data }: { data: (typeof audit)[number] }) => void audit.push(data)),
    },
    hod_departments: { findMany: vi.fn(async () => []) },
    assistant_departments: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const gateway = { disconnectUser: vi.fn() };
  const service = new UsersService(prisma as never, {} as never, gateway as never);
  return { service, prisma, accounts, audit, gateway };
}

const body = (newPassword = PASSWORD, confirmPassword = newPassword) => ({ newPassword, confirmPassword });

describe('who may reset whom', () => {
  const target = (role: role_enum) => ({ id: 't', role, is_active: true });

  it.each([role_enum.EMPLOYEE, role_enum.HOD, role_enum.HR, role_enum.PURCHASE_HEAD, role_enum.DEPARTMENT_CONTROLLER])(
    'MD, EA and PA may reset a %s',
    (role) => {
      for (const actor of [role_enum.MD, role_enum.EA, role_enum.PA]) {
        expect(canResetPassword(who('a', actor), target(role))).toBe(true);
      }
    },
  );

  it.each([role_enum.MD, role_enum.ADMIN, role_enum.VENDOR])('nobody in the directory may reset a %s', (role) => {
    for (const actor of [role_enum.MD, role_enum.EA, role_enum.PA]) {
      expect(canResetPassword(who('a', actor), target(role))).toBe(false);
    }
  });

  it('lets only the MD reset the EA and PA', () => {
    for (const role of [role_enum.EA, role_enum.PA]) {
      expect(canResetPassword(who('a', role_enum.MD), target(role))).toBe(true);
      expect(canResetPassword(who('a', role_enum.EA), target(role))).toBe(false);
      expect(canResetPassword(who('a', role_enum.PA), target(role))).toBe(false);
    }
  });

  it.each([role_enum.EMPLOYEE, role_enum.HOD, role_enum.HR, role_enum.ADMIN, role_enum.PURCHASE_HEAD])(
    'gives a %s no directory action at all',
    (actor) => {
      expect(canResetPassword(who('a', actor), target(role_enum.EMPLOYEE))).toBe(false);
    },
  );
});

describe('route authorization', () => {
  const handler = UsersController.prototype.adminResetPassword;
  const context = (role: role_enum) =>
    ({
      getHandler: () => handler,
      getClass: () => UsersController,
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    }) as never;
  const allows = (role: role_enum) => {
    try {
      return new RolesGuard().canActivate(context(role)) === true;
    } catch {
      return false;
    }
  };

  it('admits MD, EA, PA and the existing ADMIN, and no other role', () => {
    const admitted = Object.values(role_enum).filter(allows);
    expect(admitted.sort()).toEqual(['ADMIN', 'EA', 'MD', 'PA']);
  });
});

describe('UsersService.adminResetPassword', () => {
  it('stores a bcrypt hash, stamps the change, spends reset codes, audits and drops sockets', async () => {
    const { service, accounts, audit, prisma, gateway } = build();
    const out = await service.adminResetPassword('emp', body(), who('ea', role_enum.EA));

    const emp = accounts.get('emp')!;
    expect(await bcrypt.compare(PASSWORD, emp.password_hash)).toBe(true);
    expect(await bcrypt.compare('Old-Passw0rd!', emp.password_hash)).toBe(false);
    expect(emp.password_changed_at).toBeInstanceOf(Date);
    expect(prisma.otpVerification.updateMany).toHaveBeenCalled();
    expect(gateway.disconnectUser).toHaveBeenCalledWith('emp');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'ADMIN_PASSWORD_RESET', user_id: 'ea' });
    expect(JSON.parse(audit[0]!.new_value)).toMatchObject({ outcome: 'SUCCESS', actorRole: 'EA' });
    expect(JSON.stringify([out, audit])).not.toContain(PASSWORD);
    expect(JSON.stringify([out, audit])).not.toContain(emp.password_hash);
  });

  it.each([
    ['a privileged target', 'boss', who('ea', role_enum.EA), ForbiddenException],
    ['an ADMIN target', 'admin', who('boss', role_enum.MD), ForbiddenException],
    ['a peer', 'pa', who('ea', role_enum.EA), ForbiddenException],
    ['yourself', 'ea', who('ea', role_enum.EA), ForbiddenException],
    ['a Digital Marketing account', 'dm', who('boss', role_enum.MD), ForbiddenException],
    ['an inactive account', 'off', who('ea', role_enum.EA), BadRequestException],
    ['a deleted account', 'gone', who('ea', role_enum.EA), NotFoundException],
    ['an unknown id', 'nobody', who('ea', role_enum.EA), NotFoundException],
  ])('refuses %s without writing a password', async (_name, id, actor, error) => {
    const { service, prisma, audit } = build();
    await expect(service.adminResetPassword(id, body(), actor)).rejects.toBeInstanceOf(error);
    expect(prisma.users.update).not.toHaveBeenCalled();
    expect(audit.every((a) => JSON.parse(a.new_value).outcome === 'REFUSED')).toBe(true);
  });

  it('refuses a confirmation that does not match', async () => {
    const { service, prisma } = build();
    await expect(
      service.adminResetPassword('emp', body(PASSWORD, `${PASSWORD}x`), who('ea', role_enum.EA)),
    ).rejects.toThrow('do not match');
    expect(prisma.users.update).not.toHaveBeenCalled();
  });

  it('stops after ten attempts a minute from one person, and not from another', async () => {
    const { service } = build();
    for (let i = 0; i < 10; i++) {
      await service.adminResetPassword('nobody', body(), who('ea', role_enum.EA)).catch(() => {});
    }
    await expect(service.adminResetPassword('emp', body(), who('ea', role_enum.EA))).rejects.toMatchObject({ status: 429 });
    await expect(service.adminResetPassword('emp', body(), who('pa', role_enum.PA))).resolves.toBeDefined();
  });

  it('also guards the temporary password route against taking over a privileged account', async () => {
    const { service, prisma } = build();
    await expect(service.resetPassword('admin', who('ea', role_enum.EA))).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.users.update).not.toHaveBeenCalled();
  });
});

describe('request validation', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const check = (value: unknown) => pipe.transform(value, { type: 'body', metatype: AdminResetPasswordDto });

  it('accepts a password that meets the policy', async () => {
    await expect(check(body())).resolves.toBeDefined();
  });

  it.each(['', '        ', 'short1!', 'alllowercase1!', 'NoDigits!!', 'NoSymbol123', `Aa1!${'x'.repeat(80)}`])(
    'rejects %j',
    async (password) => {
      await expect(check(body(password))).rejects.toBeInstanceOf(BadRequestException);
    },
  );

  it('rejects extra fields such as a role or a user id', async () => {
    await expect(check({ ...body(), role: 'MD' })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('session revocation', () => {
  const jwt = new JwtService({ secret: process.env.JWT_SECRET ?? '' });

  function sessions() {
    const world = build();
    const auth = new AuthService(world.prisma as never, jwt, {} as never, {} as never);
    const guard = new JwtAuthGuard({ getAllAndOverride: () => false } as never, jwt, world.prisma as never);
    const use = (token: string) =>
      guard.canActivate({
        getHandler: () => null,
        getClass: () => null,
        switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${token}` }, url: '/x' }) }),
      } as never);
    const login = async (username: string, password: string) =>
      (await auth.login({ username, password })).accessToken!;
    return { ...world, use, login };
  }

  it('ends every earlier session of that account and only that account', async () => {
    const { service, use, login } = sessions();
    const before = await login('emp', 'Old-Passw0rd!');
    const other = await login('emp2', 'Old-Passw0rd!');
    await expect(use(before)).resolves.toBe(true);

    await service.adminResetPassword('emp', body(), who('ea', role_enum.EA));

    await expect(use(before)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(login('emp', 'Old-Passw0rd!')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(use(await login('emp', PASSWORD))).resolves.toBe(true);
    await expect(use(other)).resolves.toBe(true);
  });

  it('rejects a token signed before the stamp existed, once the password has changed', async () => {
    const { use, accounts } = sessions();
    const legacy = jwt.sign({ sub: 'emp', role: 'EMPLOYEE', iat: Math.floor(Date.now() / 1000) - 60 });
    await expect(use(legacy)).resolves.toBe(true);
    accounts.get('emp')!.password_changed_at = new Date();
    await expect(use(legacy)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects the token of a deactivated account', async () => {
    const { use, login, accounts } = sessions();
    const token = await login('emp', 'Old-Passw0rd!');
    accounts.get('emp')!.is_active = false;
    await expect(use(token)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
