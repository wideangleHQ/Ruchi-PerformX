import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma, role_enum } from '@prisma/client';

import { AssetLifecycleService } from './asset-lifecycle.service';
import { maintenanceBlocker, requestBlocker } from './asset-lifecycle-rules';
import { JwtPayload } from '../../common/types/jwt-payload.type';

const who = (role: role_enum, sub = 'u1'): JwtPayload => ({
  sub, role, username: sub, departmentId: null, departmentIds: [], canAccessCareerHR: false,
});

describe('asset state rules', () => {
  it('disposes only after retiring, and nothing moves a disposed asset', () => {
    expect(requestBlocker('DISPOSE', 'IN_USE')).toMatch(/Retire/);
    expect(requestBlocker('DISPOSE', 'RETIRED')).toBeNull();
    expect(requestBlocker('RETIRE', 'RETIRED')).toMatch(/retired/);
    expect(requestBlocker('RETIRE', 'IN_REPAIR')).toMatch(/repair/);
    expect(requestBlocker('DEPARTMENT_TRANSFER', 'DISPOSED')).toMatch(/disposed/);
    expect(requestBlocker('DEPARTMENT_TRANSFER', 'IN_USE')).toBeNull();
  });

  it('repairs start from a working asset and finish only from repair', () => {
    expect(maintenanceBlocker('START', 'IN_USE')).toBeNull();
    expect(maintenanceBlocker('START', 'IN_REPAIR')).toMatch(/Already/);
    expect(maintenanceBlocker('START', 'RETIRED')).toMatch(/retired/);
    expect(maintenanceBlocker('FINISH', 'IN_USE')).toMatch(/not in repair/);
    expect(maintenanceBlocker('FINISH', 'IN_REPAIR')).toBeNull();
  });
});

function build(opts: { owner?: string; availability?: string; type?: string; request?: Record<string, unknown> | null; won?: number; dup?: boolean } = {}) {
  const lifecycle = {
    asset_id: 'a1', asset_tag: 'LT-1', category: 'Laptop', condition: 'GOOD', availability: opts.availability ?? 'IN_USE',
    department_id: 'd1', purchase_cost: new Prisma.Decimal('900'), purchase_date: null, warranty_until: null, next_service_due: null, disposal_method: null,
  };
  const req = opts.request === null ? null : {
    id: 'r1', asset_id: 'a1', kind: 'RETIRE', status: 'PENDING', reason: 'old', disposal_method: null, to_department_id: null, requested_by_id: 'asker', ...opts.request,
  };
  const prisma = {
    company_assets: { findFirst: vi.fn(async () => ({ id: 'a1', owner_id: opts.owner ?? 'holder', label: 'MacBook', asset_type: opts.type ?? 'HARDWARE', notes: null, created_at: new Date() })), findMany: vi.fn(async () => []) },
    asset_lifecycle: {
      findUnique: vi.fn(async () => lifecycle),
      create: vi.fn(async (_q: unknown) => {
        if (opts.dup) throw new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
        return lifecycle;
      }),
      update: vi.fn(async (_q: unknown) => lifecycle),
      updateMany: vi.fn(async (_q: unknown) => ({ count: opts.won ?? 1 })),
    },
    asset_events: { create: vi.fn(async (_q: unknown) => ({})), findMany: vi.fn(async () => []) },
    asset_handovers: { findMany: vi.fn(async () => []) },
    asset_requests: {
      findMany: vi.fn(async () => []), findFirst: vi.fn(async () => req),
      create: vi.fn(async (_q: unknown) => ({ id: 'r9' })), updateMany: vi.fn(async (_q: unknown) => ({ count: opts.won ?? 1 })),
    },
    departments: { findFirst: vi.fn(async () => ({ id: 'd2' })), findMany: vi.fn(async () => []) },
    users: { findMany: vi.fn(async () => [{ id: 'approver' }]) },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const documents = { list: vi.fn(async () => []) };
  const notifications = { notifyMany: vi.fn(async () => []) };
  const svc = new AssetLifecycleService(prisma as never, documents as never, notifications as never);
  return { svc, prisma, notifications };
}

const registerDto = { assetTag: ' lt-9 ', category: 'Laptop' };

describe('registration and edits', () => {
  it('lets the holder register and upper-cases the tag', async () => {
    const { svc, prisma } = build();
    await svc.register('a1', registerDto, who(role_enum.EMPLOYEE, 'holder'));
    const data = (prisma.asset_lifecycle.create.mock.calls[0]![0] as { data: { asset_tag: string } }).data;
    expect(data.asset_tag).toBe('LT-9');
    expect(prisma.asset_events.create).toHaveBeenCalled();
  });

  it('refuses someone who does not hold it, and passwords have no lifecycle', async () => {
    await expect(build().svc.register('a1', registerDto, who(role_enum.EMPLOYEE, 'other'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build({ type: 'PASSWORD' }).svc.register('a1', registerDto, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('turns a duplicate tag into a conflict', async () => {
    await expect(build({ dup: true }).svc.register('a1', registerDto, who(role_enum.MD))).rejects.toBeInstanceOf(ConflictException);
  });

  it('keeps cost to the office roles, and the holder can still fix other details', async () => {
    const { svc, prisma } = build();
    await expect(svc.update('a1', { purchaseCost: '5' }, who(role_enum.EMPLOYEE, 'holder'))).rejects.toBeInstanceOf(ForbiddenException);
    await svc.update('a1', { condition: 'FAIR' }, who(role_enum.EMPLOYEE, 'holder'));
    expect(prisma.asset_events.create).toHaveBeenCalled();
  });

  it('freezes retired assets and reads are open to HR but writes are not', async () => {
    await expect(build({ availability: 'RETIRED' }).svc.update('a1', { condition: 'POOR' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
    await expect(build().svc.get('a1', who(role_enum.HR))).resolves.toBeTruthy();
    await expect(build().svc.update('a1', { condition: 'POOR' }, who(role_enum.HR))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build().svc.get('a1', who(role_enum.EMPLOYEE, 'stranger'))).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('maintenance', () => {
  it('cannot be started twice and cannot be finished unless in repair', async () => {
    await expect(build({ availability: 'IN_REPAIR' }).svc.startMaintenance('a1', { note: 'screen' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
    await expect(build().svc.finishMaintenance('a1', {}, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('records repair cost only for the office, and detects a race', async () => {
    await expect(build({ availability: 'IN_REPAIR' }).svc.finishMaintenance('a1', { cost: '50' }, who(role_enum.EMPLOYEE, 'holder'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build({ won: 0 }).svc.startMaintenance('a1', { note: 'x' }, who(role_enum.MD))).rejects.toBeInstanceOf(ConflictException);
    const { svc, prisma } = build({ availability: 'IN_REPAIR' });
    await svc.finishMaintenance('a1', { cost: '50', nextServiceDue: '2027-01-01' }, who(role_enum.MD));
    expect(prisma.asset_events.create).toHaveBeenCalled();
  });
});

describe('sensitive requests', () => {
  it('lets the holder ask and notifies the approvers', async () => {
    const { svc, prisma, notifications } = build({ request: null });
    await svc.request('a1', { kind: 'RETIRE', reason: 'end of life' }, who(role_enum.EMPLOYEE, 'holder'));
    expect(prisma.asset_requests.create).toHaveBeenCalled();
    expect(notifications.notifyMany).toHaveBeenCalled();
  });

  it('refuses a duplicate open request, a same-department move and a disposal without a method', async () => {
    await expect(build().svc.request('a1', { kind: 'RETIRE', reason: 'x' }, who(role_enum.MD))).rejects.toBeInstanceOf(ConflictException);
    await expect(build({ request: null }).svc.request('a1', { kind: 'DEPARTMENT_TRANSFER', reason: 'x', toDepartmentId: 'd1' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
    await expect(build({ request: null, availability: 'RETIRED' }).svc.request('a1', { kind: 'DISPOSE', reason: 'x' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps deciding to the office roles and never the requester', async () => {
    await expect(build().svc.decide('a1', 'r1', { decision: 'APPROVE' }, who(role_enum.EMPLOYEE, 'holder'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build().svc.decide('a1', 'r1', { decision: 'APPROVE' }, who(role_enum.MD, 'asker'))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build().svc.decide('a1', 'r1', { decision: 'REJECT' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('applies an approval to the asset and writes the history, and the second decision loses', async () => {
    const { svc, prisma } = build();
    await svc.decide('a1', 'r1', { decision: 'APPROVE' }, who(role_enum.MD));
    const upd = prisma.asset_lifecycle.update.mock.calls[0]![0] as { data: { availability: string } };
    expect(upd.data.availability).toBe('RETIRED');
    expect(prisma.asset_events.create).toHaveBeenCalled();
    await expect(build({ won: 0 }).svc.decide('a1', 'r1', { decision: 'APPROVE' }, who(role_enum.MD))).rejects.toBeInstanceOf(ConflictException);
    await expect(build({ request: { status: 'APPROVED' } }).svc.decide('a1', 'r1', { decision: 'APPROVE' }, who(role_enum.MD))).rejects.toBeInstanceOf(ConflictException);
  });

  it('a rejection changes nothing on the asset', async () => {
    const { svc, prisma } = build();
    await svc.decide('a1', 'r1', { decision: 'REJECT', comment: 'still needed' }, who(role_enum.EA));
    expect(prisma.asset_lifecycle.update).not.toHaveBeenCalled();
  });

  it('hides the approval queue from everyone else', async () => {
    await expect(build().svc.pending(who(role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
  });
});
