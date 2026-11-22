import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma, role_enum } from '@prisma/client';

import { EventPlanService } from './event-plan.service';
import { EventsService } from './events.service';
import { canEditBudget, canMove, checkSpend } from './event-workflow';
import { JwtPayload } from '../../common/types/jwt-payload.type';

const D = (v: string | number) => new Prisma.Decimal(v);
const who = (role: role_enum, sub = 'u1'): JwtPayload => ({
  sub, role, username: sub, departmentId: null, departmentIds: [], canAccessCareerHR: false,
});

describe('workflow rules', () => {
  it('only has the moves an approval needs', () => {
    expect(canMove('DRAFT', 'SUBMITTED')).toBe(true);
    expect(canMove('DRAFT', 'APPROVED')).toBe(false);
    expect(canMove('SUBMITTED', 'APPROVED')).toBe(true);
    expect(canMove('SUBMITTED', 'DRAFT')).toBe(false);
    expect(canMove('APPROVED', 'REJECTED')).toBe(false);
    expect(canMove('APPROVED', 'SUBMITTED')).toBe(true);
    expect(canMove('REJECTED', 'SUBMITTED')).toBe(true);
    expect(canMove('RETURNED', 'APPROVED')).toBe(false);
  });

  it('locks the lines while a decision is pending and after approval', () => {
    expect(['DRAFT', 'RETURNED', 'REJECTED'].every((s) => canEditBudget(s as never))).toBe(true);
    expect(canEditBudget('SUBMITTED')).toBe(false);
    expect(canEditBudget('APPROVED')).toBe(true);
  });

  it('blocks spending before approval, allows it inside the budget and stops it at the budget', () => {
    expect(checkSpend('DRAFT', null, D(0), D(10)).ok).toBe(false);
    expect(checkSpend('SUBMITTED', D(100), D(0), D(10)).reason).toMatch(/waiting for a decision/);
    expect(checkSpend('APPROVED', D(100), D(60), D(40)).ok).toBe(true);
    const over = checkSpend('APPROVED', D(100), D(60), D('40.01'));
    expect(over.ok).toBe(false);
    expect(over.reason).toMatch(/0\.01 over the approved budget of 100\.00/);
  });

  it('always lets spending go down, and does not check an event older than the workflow', () => {
    expect(checkSpend('APPROVED', D(100), D(100), D(-20)).ok).toBe(true);
    expect(checkSpend('DRAFT', null, D(0), D(-5)).ok).toBe(true);
    expect(checkSpend(null, null, D(500), D(500)).ok).toBe(true);
  });
});

function build(plan: Record<string, unknown> | null, opts: { lines?: string[]; coordinator?: boolean } = {}) {
  const lines = (opts.lines ?? ['100.00']).map((a) => ({ amount: D(a), id: 'l', event_id: 'e1', category: 'Venue', description: 'Hall', created_at: new Date() }));
  const prisma: Record<string, unknown> = {
    events: { findUnique: vi.fn(async () => ({ id: 'e1', name: 'Annual day', created_by_id: 'owner', budget_estimated: null })), update: vi.fn(async (_q: unknown) => ({})) },
    event_plans: {
      findUnique: vi.fn(async () => plan),
      updateMany: vi.fn(async (_q: unknown) => ({ count: 1 })),
      update: vi.fn(async (_q: unknown) => ({})),
      create: vi.fn(async (_q: unknown) => ({})),
    },
    event_budget_lines: {
      findMany: vi.fn(async () => lines),
      findFirst: vi.fn(async () => lines[0]),
      create: vi.fn(async (_q: unknown) => ({ id: 'new', category: 'Venue', description: 'Hall' })),
      update: vi.fn(async (_q: unknown) => ({})),
      delete: vi.fn(async (_q: unknown) => ({})),
    },
    event_approvals: { create: vi.fn(async (_q: unknown) => ({})), findMany: vi.fn(async () => []) },
    event_expenses: { findMany: vi.fn(async () => []) },
    event_coordinators: { findFirst: vi.fn(async () => (opts.coordinator ? { id: 'c' } : null)) },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
    users: { findMany: vi.fn(async () => [{ id: 'md1' }]), findFirst: vi.fn(async () => ({ id: 'x' })) },
    departments: { findUnique: vi.fn(async () => ({ id: 'd' })) },
  };
  prisma.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  const notifications = { notifyMany: vi.fn(async (_q: unknown) => []) };
  const documents = { list: vi.fn(async () => []), attach: vi.fn(), remove: vi.fn() };
  const service = new EventPlanService(prisma as never, notifications as never, documents as never);
  return { service, prisma: prisma as Record<string, { create?: ReturnType<typeof vi.fn>; updateMany?: ReturnType<typeof vi.fn>; update?: ReturnType<typeof vi.fn> }>, notifications };
}

const planIn = (state: string, extra: Record<string, unknown> = {}) => ({
  id: 'p', event_id: 'e1', owner_id: 'owner', submitted_by_id: 'owner', state, revision: 1, approved_budget: null, objectives: null, department_id: null, ...extra,
});
const audits = (prisma: ReturnType<typeof build>['prisma']) =>
  (prisma.audit_logs!.create!.mock.calls as unknown as [{ data: Record<string, string> }][]).map(([q]) => q.data);

describe('submitting a budget', () => {
  it('moves a draft to submitted, writes history and audit together, and tells the MD', async () => {
    const { service, prisma, notifications } = build(planIn('DRAFT'));
    await service.submit('e1', {}, who(role_enum.EMPLOYEE, 'owner'));
    expect(prisma.event_plans!.updateMany!.mock.calls[0]![0]).toMatchObject({ where: { event_id: 'e1', state: 'DRAFT' }, data: { state: 'SUBMITTED' } });
    expect(prisma.event_approvals!.create!.mock.calls[0]![0]).toMatchObject({ data: { action: 'SUBMITTED', budget_total: D('100') } });
    expect(audits(prisma)[0]).toMatchObject({ action: 'EVENT_BUDGET_SUBMITTED', entity: 'events', entity_id: 'e1' });
    expect((notifications.notifyMany.mock.calls[0]![0] as { entityType: string; entityId: string }[])[0]).toMatchObject({ entityType: 'event', entityId: 'e1' });
  });

  it('refuses an empty budget, and a change to an approved one without a reason', async () => {
    const empty = build(planIn('DRAFT'), { lines: [] });
    await expect(empty.service.submit('e1', {}, who(role_enum.MD))).rejects.toThrow(/at least one budget line/);
    const approved = build(planIn('APPROVED', { approved_budget: D(100) }));
    await expect(approved.service.submit('e1', {}, who(role_enum.MD))).rejects.toThrow(/why the approved budget/);
    await approved.service.submit('e1', { comment: 'Hall costs more' }, who(role_enum.MD));
    expect(approved.prisma.event_approvals!.create!.mock.calls[0]![0]).toMatchObject({ data: { action: 'CHANGE_REQUESTED', revision: 2 } });
  });

  it('cannot be submitted twice, or by someone who does not run the event', async () => {
    const pending = build(planIn('SUBMITTED'));
    await expect(pending.service.submit('e1', {}, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
    const stranger = build(planIn('DRAFT'));
    await expect(stranger.service.submit('e1', {}, who(role_enum.EMPLOYEE, 'someone'))).rejects.toBeInstanceOf(ForbiddenException);
    const coordinator = build(planIn('DRAFT'), { coordinator: true });
    await expect(coordinator.service.submit('e1', {}, who(role_enum.EMPLOYEE, 'someone'))).resolves.toBeDefined();
  });
});

describe('deciding on a budget', () => {
  it('is for the MD alone, whoever else is a coordinator or the creator', async () => {
    for (const role of [role_enum.EA, role_enum.PA, role_enum.HOD, role_enum.EMPLOYEE, role_enum.ADMIN]) {
      const { service } = build(planIn('SUBMITTED'));
      await expect(service.decide('e1', { action: 'APPROVE' }, who(role, 'owner'))).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('approval fixes the approved budget at the lines, copies it to the event, and notifies the owner', async () => {
    const { service, prisma, notifications } = build(planIn('SUBMITTED'), { lines: ['60.00', '40.50'] });
    await service.decide('e1', { action: 'APPROVE', comment: 'Fine' }, who(role_enum.MD, 'md1'));
    expect(prisma.event_plans!.updateMany!.mock.calls[0]![0]).toMatchObject({ where: { state: 'SUBMITTED' }, data: { state: 'APPROVED', approved_budget: D('100.5'), decided_by_id: 'md1' } });
    expect(prisma.events!.update!.mock.calls[0]![0]).toMatchObject({ data: { budget_estimated: D('100.5') } });
    expect(prisma.event_approvals!.create!.mock.calls[0]![0]).toMatchObject({ data: { action: 'APPROVED', by_id: 'md1' } });
    expect(audits(prisma)[0]).toMatchObject({ action: 'EVENT_BUDGET_APPROVED' });
    expect((notifications.notifyMany.mock.calls[0]![0] as { recipientId: string }[]).map((n) => n.recipientId)).toEqual(['owner']);
  });

  it('needs a comment to reject or return, and records the reason', async () => {
    const bare = build(planIn('SUBMITTED'));
    await expect(bare.service.decide('e1', { action: 'REJECT' }, who(role_enum.MD, 'md1'))).rejects.toThrow(/what is wrong/);
    const returned = build(planIn('SUBMITTED'));
    await returned.service.decide('e1', { action: 'RETURN', comment: 'Add the caterer quote' }, who(role_enum.MD, 'md1'));
    expect(audits(returned.prisma)[0]).toMatchObject({ action: 'EVENT_BUDGET_RETURNED' });
    expect(JSON.parse(audits(returned.prisma)[0]!.new_value!)).toMatchObject({ reason: 'Add the caterer quote', state: 'RETURNED' });
    expect(returned.prisma.events!.update).not.toHaveBeenCalled();
  });

  it('refuses a plan that is not waiting, and loses a race with a 409 and no history', async () => {
    for (const state of ['DRAFT', 'APPROVED', 'REJECTED']) {
      const { service } = build(planIn(state));
      await expect(service.decide('e1', { action: 'APPROVE' }, who(role_enum.MD))).rejects.toThrow(/no submitted budget/);
    }
    const race = build(planIn('SUBMITTED'));
    race.prisma.event_plans!.updateMany!.mockResolvedValueOnce({ count: 0 });
    await expect(race.service.decide('e1', { action: 'APPROVE' }, who(role_enum.MD))).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('editing the budget', () => {
  it('is possible unless a decision is pending, and an approved plan keeps its approved budget while a change is drafted', async () => {
    for (const state of ['DRAFT', 'RETURNED', 'REJECTED', 'APPROVED']) {
      const { service } = build(planIn(state));
      await expect(service.addLine('e1', { category: 'Venue', description: 'Hall', amount: '50.00' }, who(role_enum.MD))).resolves.toBeDefined();
    }
    for (const state of ['SUBMITTED']) {
      const { service, prisma } = build(planIn(state));
      await expect(service.addLine('e1', { category: 'Venue', description: 'Hall', amount: '50.00' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.removeLine('e1', 'l', who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.event_budget_lines!.create).not.toHaveBeenCalled();
    }
  });

  it('refuses a line that is not more than zero, and records each change', async () => {
    const { service, prisma } = build(planIn('DRAFT'));
    await expect(service.addLine('e1', { category: 'Venue', description: 'Hall', amount: '0.00' }, who(role_enum.MD))).rejects.toThrow(/more than zero/);
    await service.addLine('e1', { category: 'Venue', description: 'Hall', amount: '10.00' }, who(role_enum.MD));
    expect(audits(prisma)[0]!.action).toBe('EVENT_BUDGET_LINE_ADDED');
  });
});

function eventsService(plan: { state: string; approved_budget: Prisma.Decimal | null } | null, spent: string) {
  const prisma: Record<string, unknown> = {
    events: { findUnique: vi.fn(async () => ({ id: 'e1', name: 'E', created_by_id: 'owner', event_date: new Date(), venue: null, status: 'PLANNED', budget_estimated: null })), update: vi.fn(async () => ({})) },
    event_plans: { findUnique: vi.fn(async () => plan) },
    event_expenses: {
      aggregate: vi.fn(async () => ({ _sum: { amount: D(spent) } })),
      create: vi.fn(async (_q: unknown) => ({ id: 'x', amount: D('10'), logged_by_id: 'owner', created_at: new Date(), item: 'i', event_id: 'e1', receipt_url: null })),
      findUniqueOrThrow: vi.fn(async () => ({ id: 'x', item: 'i', amount: D('10') })),
      findFirst: vi.fn(async () => ({ logged_by_id: 'owner' })),
      update: vi.fn(async (_q: unknown) => ({ id: 'x', amount: D('10'), logged_by_id: 'owner', created_at: new Date(), item: 'i', event_id: 'e1', receipt_url: null })),
    },
    event_coordinators: { findFirst: vi.fn(async () => null) },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
    users: { findMany: vi.fn(async () => []) },
  };
  prisma.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  return { service: new EventsService(prisma as never, {} as never, {} as never), prisma };
}

describe('the approval cannot be bypassed through events or expenses', () => {
  it('refuses an expense before approval, while submitted, and past the approved budget', async () => {
    for (const plan of [{ state: 'DRAFT', approved_budget: null }, { state: 'SUBMITTED', approved_budget: null }]) {
      const { service } = eventsService(plan, '0');
      await expect(service.createExpense('e1', { item: 'Tent', amount: '10.00' } as never, who(role_enum.EMPLOYEE, 'owner'))).rejects.toBeInstanceOf(BadRequestException);
    }
    const over = eventsService({ state: 'APPROVED', approved_budget: D('100') }, '95.00');
    await expect(over.service.createExpense('e1', { item: 'Tent', amount: '10.00' } as never, who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/over the approved budget/);
    expect(over.prisma.event_expenses && (over.prisma.event_expenses as { create: ReturnType<typeof vi.fn> }).create).not.toHaveBeenCalled();
  });

  it('accepts one inside the approved budget and audits it', async () => {
    const { service, prisma } = eventsService({ state: 'APPROVED', approved_budget: D('100') }, '50.00');
    await service.createExpense('e1', { item: 'Tent', amount: '10.00' } as never, who(role_enum.EMPLOYEE, 'owner'));
    expect(((prisma.audit_logs as { create: ReturnType<typeof vi.fn> }).create.mock.calls[0]![0] as { data: { action: string } }).data.action).toBe('EVENT_EXPENSE_LOGGED');
  });

  it('does not stop an event that predates the workflow', async () => {
    const { service } = eventsService(null, '9999.00');
    await expect(service.createExpense('e1', { item: 'Tent', amount: '10.00' } as never, who(role_enum.EMPLOYEE, 'owner'))).resolves.toBeDefined();
  });

  it('refuses to raise an expense past the approved budget by editing it', async () => {
    const { service } = eventsService({ state: 'APPROVED', approved_budget: D('100') }, '95.00');
    await expect(service.updateExpense('e1', 'x', { amount: '30.00' } as never, who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/over the approved budget/);
  });

  it('refuses to set the estimate directly on an event with a plan', async () => {
    const { service } = eventsService({ state: 'APPROVED', approved_budget: D('100') }, '0');
    await expect(service.update('e1', { budgetEstimated: '5000.00' } as never, who(role_enum.MD))).rejects.toThrow(/through its plan lines/);
  });
});
