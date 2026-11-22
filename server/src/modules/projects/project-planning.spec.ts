import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma, role_enum } from '@prisma/client';

import { ProjectPlanningService } from './project-planning.service';
import { budgetLineProblem, budgetTotals, resourceProblem } from './project-planning-rules';
import { JwtPayload } from '../../common/types/jwt-payload.type';

const D = (v: string) => new Prisma.Decimal(v);
const who = (role: role_enum, sub = 'u1'): JwtPayload => ({
  sub, role, username: sub, departmentId: null, departmentIds: [], canAccessCareerHR: false,
});

describe('planning rules', () => {
  it('keeps planned, allocated and spent in order', () => {
    expect(budgetLineProblem(D('100'), D('0'), D('0'))).toBeNull();
    expect(budgetLineProblem(D('0'), D('0'), D('0'))).toMatch(/more than zero/);
    expect(budgetLineProblem(D('100'), D('120'), D('0'))).toMatch(/more than the planned/);
    expect(budgetLineProblem(D('100'), D('50'), D('60'))).toMatch(/more than the 50.00 allocated/);
    expect(budgetLineProblem(D('100'), D('-1'), D('0'))).toMatch(/negative/);
    expect(resourceProblem(D('2'), D('3'))).toMatch(/more than/);
    expect(resourceProblem(D('2'), D('2'))).toBeNull();
  });

  it('totals as exact decimals', () => {
    const t = budgetTotals([
      { planned_amount: D('0.10'), allocated_amount: D('0.10'), spent_amount: D('0.00') },
      { planned_amount: D('0.20'), allocated_amount: D('0.00'), spent_amount: D('0.00') },
    ]);
    expect(t).toMatchObject({ planned: '0.30', allocated: '0.10', unallocated: '0.20', remaining: '0.10' });
  });
});

function build(opts: { status?: string; memberRole?: string | null; line?: Record<string, unknown> } = {}) {
  const line = { id: 'l1', project_id: 'p1', category: 'c', description: 'd', planned_amount: D('100'), allocated_amount: D('0'), spent_amount: D('0'), created_at: new Date(), ...opts.line };
  const prisma = {
    project_members: { findUnique: vi.fn(async () => (opts.memberRole === null ? null : { role: opts.memberRole ?? 'PROJECT_LEAD' })) },
    project_budget_lines: {
      findMany: vi.fn(async () => [line]), findFirst: vi.fn(async () => line),
      create: vi.fn(async (_q: unknown) => line), update: vi.fn(async (_q: unknown) => line), delete: vi.fn(async (_q: unknown) => line),
    },
    project_resources: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null), create: vi.fn(async (_q: unknown) => ({})) },
    project_risks: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null), create: vi.fn(async (_q: unknown) => ({ id: 'r1' })) },
    users: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => ({ id: 'x' })) },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
  const projects = { assertVisible: vi.fn(async () => ({ id: 'p1', title: 'P', status: opts.status ?? 'ACTIVE' })) };
  const documents = { list: vi.fn(async () => []) };
  const svc = new ProjectPlanningService(prisma as never, projects as never, documents as never);
  return { svc, prisma };
}

describe('project planning access', () => {
  it('lets a lead plan but not release or record money', async () => {
    const { svc, prisma } = build();
    await svc.addLine('p1', { category: 'c', description: 'd', plannedAmount: '50' }, who(role_enum.EMPLOYEE));
    expect(prisma.project_budget_lines.create).toHaveBeenCalled();
    await expect(svc.updateLine('p1', 'l1', { allocatedAmount: '10' }, who(role_enum.EMPLOYEE))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.updateLine('p1', 'l1', { spentAmount: '1' }, who(role_enum.EMPLOYEE))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets oversight release money, within the plan', async () => {
    const { svc, prisma } = build();
    await svc.updateLine('p1', 'l1', { allocatedAmount: '40' }, who(role_enum.MD));
    expect(prisma.project_budget_lines.update).toHaveBeenCalled();
    await expect(svc.updateLine('p1', 'l1', { allocatedAmount: '400' }, who(role_enum.EA))).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.updateLine('p1', 'l1', { spentAmount: '5' }, who(role_enum.PA))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('keeps non-members, observers and ordinary members out of planning writes', async () => {
    await expect(build({ memberRole: null }).svc.overview('p1', who(role_enum.EMPLOYEE))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build({ memberRole: 'MEMBER' }).svc.addLine('p1', { category: 'c', description: 'd', plannedAmount: '5' }, who(role_enum.EMPLOYEE))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build({ memberRole: 'OBSERVER' }).svc.addRisk('p1', { kind: 'RISK', title: 't' }, who(role_enum.EMPLOYEE))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a plain member raise a risk', async () => {
    const { svc, prisma } = build({ memberRole: 'MEMBER' });
    await svc.addRisk('p1', { kind: 'BLOCKER', title: 'vendor late' }, who(role_enum.EMPLOYEE));
    expect(prisma.project_risks.create).toHaveBeenCalled();
  });

  it('locks planning once a project is closed', async () => {
    const { svc } = build({ status: 'COMPLETED' });
    await expect(svc.addLine('p1', { category: 'c', description: 'd', plannedAmount: '5' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('will not remove a line that has money on it', async () => {
    const { svc } = build({ line: { allocated_amount: D('10') } });
    await expect(svc.removeLine('p1', 'l1', who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('needs a person for a PERSON resource and a bad quantity is refused', async () => {
    const { svc } = build();
    await expect(svc.addResource('p1', { kind: 'PERSON', name: 'x', plannedQty: '1' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.addResource('p1', { kind: 'EQUIPMENT', name: 'x', plannedQty: '0' }, who(role_enum.MD))).rejects.toBeInstanceOf(BadRequestException);
  });
});
