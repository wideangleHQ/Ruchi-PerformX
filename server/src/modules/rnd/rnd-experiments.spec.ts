import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { RndExperimentsService } from './rnd-experiments.service';
import { canEditWriteUp, canMoveReview, canMoveStage, stageBlocker, submissionBlocker } from './rnd-experiment-rules';
import { JwtPayload } from '../../common/types/jwt-payload.type';

const who = (role: role_enum, sub = 'u1'): JwtPayload => ({
  sub, role, username: sub, departmentId: null, departmentIds: [], canAccessCareerHR: false,
});

describe('experiment rules', () => {
  it('has the stage moves a board needs and no way out of archived', () => {
    expect(canMoveStage('PLANNED', 'IN_PROGRESS')).toBe(true);
    expect(canMoveStage('PLANNED', 'CONCLUDED')).toBe(false);
    expect(canMoveStage('ANALYSIS', 'IN_PROGRESS')).toBe(true);
    expect(canMoveStage('CONCLUDED', 'IN_PROGRESS')).toBe(false);
    expect(canMoveStage('ARCHIVED', 'PLANNED')).toBe(false);
  });

  it('concludes only after approval, and submits only with findings and a conclusion', () => {
    expect(stageBlocker('CONCLUDED', 'DRAFT')).toMatch(/approved/);
    expect(stageBlocker('CONCLUDED', 'APPROVED')).toBeNull();
    expect(submissionBlocker({ stage: 'PLANNED', findings: 'x', conclusion: 'y' })).toMatch(/Start the experiment/);
    expect(submissionBlocker({ stage: 'ANALYSIS', findings: '', conclusion: 'y' })).toMatch(/findings/);
    expect(submissionBlocker({ stage: 'ANALYSIS', findings: 'x', conclusion: ' ' })).toMatch(/conclusion/);
    expect(submissionBlocker({ stage: 'ANALYSIS', findings: 'x', conclusion: 'y' })).toBeNull();
  });

  it('locks the write-up while it is under review and once approved', () => {
    expect(canEditWriteUp('DRAFT', 'IN_PROGRESS')).toBe(true);
    expect(canEditWriteUp('RETURNED', 'ANALYSIS')).toBe(true);
    expect(canEditWriteUp('SUBMITTED', 'ANALYSIS')).toBe(false);
    expect(canEditWriteUp('APPROVED', 'CONCLUDED')).toBe(false);
    expect(canEditWriteUp('DRAFT', 'ARCHIVED')).toBe(false);
    expect(canMoveReview('APPROVED', 'SUBMITTED')).toBe(false);
  });
});

const base = {
  id: 'x1', project_id: 'p1', title: 'Dough hydration', objective: 'o', hypothesis: 'h', expected_outcome: 'e',
  stage: 'ANALYSIS', priority: 'MEDIUM', owner_id: 'owner', findings: 'F', observations: null, conclusion: 'C',
  review_state: 'DRAFT', created_by_id: 'owner', start_date: null, due_date: null, deleted_at: null,
  submitted_at: null, reviewed_by_id: null, reviewed_at: null, review_comment: null, created_at: new Date(), updated_at: new Date(),
};

function build(over: Record<string, unknown> = {}, opts: { member?: boolean; experimentMember?: boolean; roster?: string[] } = {}) {
  const exp = { ...base, ...over };
  const prisma: Record<string, unknown> = {
    rnd_experiments: {
      findFirst: vi.fn(async () => exp),
      findMany: vi.fn(async (_q: unknown) => [exp]),
      count: vi.fn(async () => 1),
      create: vi.fn(async (_q: unknown) => exp),
      update: vi.fn(async (_q: unknown) => exp),
      updateMany: vi.fn(async (_q: unknown) => ({ count: 1 })),
    },
    rnd_experiment_members: {
      findFirst: vi.fn(async () => (opts.experimentMember ? { id: 'm' } : null)),
      findMany: vi.fn(async (_q: unknown) => []),
      createMany: vi.fn(async (_q: unknown) => ({})),
      deleteMany: vi.fn(async (_q: unknown) => ({})),
    },
    rnd_experiment_updates: { create: vi.fn(async (_q: unknown) => ({})), findMany: vi.fn(async () => []) },
    rnd_team_members: { findMany: vi.fn(async () => (opts.roster ?? ['owner']).map((user_id) => ({ user_id }))) },
    projects: { findFirst: vi.fn(async () => ({ id: 'p1' })), findMany: vi.fn(async () => []) },
    users: {
      findMany: vi.fn(async (q: { where: { id?: { in: string[] }; role?: unknown } }) =>
        q.where.role ? [{ id: 'reviewer' }] : (q.where.id?.in ?? []).map((id) => ({ id, role: 'EMPLOYEE', full_name: id }))),
    },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
  };
  prisma.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  const rnd = { isMember: vi.fn(async () => opts.member ?? false) };
  const notifications = { notifyMany: vi.fn(async (_q: unknown) => []) };
  const documents = { list: vi.fn(async () => []), attach: vi.fn(async () => ({})), remove: vi.fn() };
  const service = new RndExperimentsService(prisma as never, rnd as never, notifications as never, documents as never);
  return { service, prisma, notifications, documents };
}

type Mock = { mock: { calls: unknown[][] } };
const audit = (prisma: Record<string, unknown>) =>
  ((prisma.audit_logs as { create: Mock }).create.mock.calls as unknown as [{ data: Record<string, string> }][]).map(([q]) => q.data);

describe('who can see an experiment', () => {
  it('lets the oversight roles read any, and people outside the team see nothing', async () => {
    for (const role of [role_enum.MD, role_enum.EA, role_enum.PA]) {
      await expect(build().service.get('x1', who(role, 'boss'))).resolves.toMatchObject({ id: 'x1' });
    }
    for (const role of [role_enum.HOD, role_enum.EMPLOYEE, role_enum.ADMIN, role_enum.HR]) {
      await expect(build().service.get('x1', who(role, 'other'))).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it('shows a roster member only experiments they own, started or were added to', async () => {
    await expect(build({}, { member: true }).service.get('x1', who(role_enum.EMPLOYEE, 'owner'))).resolves.toBeDefined();
    await expect(build({}, { member: true, experimentMember: true }).service.get('x1', who(role_enum.EMPLOYEE, 'colleague'))).resolves.toBeDefined();
    await expect(build({}, { member: true }).service.get('x1', who(role_enum.EMPLOYEE, 'stranger'))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('narrows the board for a roster member and shows an outsider an empty one', async () => {
    const member = build({}, { member: true });
    await member.service.list({}, who(role_enum.EMPLOYEE, 'owner'));
    const where = JSON.stringify((member.prisma.rnd_experiments as { findMany: Mock }).findMany.mock.calls[0]![0]);
    expect(where).toContain('"owner_id":"owner"');
    const outsider = build({}, { member: false });
    await expect(outsider.service.list({}, who(role_enum.EMPLOYEE, 'o'))).resolves.toMatchObject({ data: [], total: 0 });
    expect((outsider.prisma.rnd_experiments as { findMany: Mock }).findMany.mock.calls).toHaveLength(0);
  });
});

describe('moving an experiment', () => {
  it('moves one stage along with a log entry and an audit row, written together', async () => {
    const { service, prisma } = build({ stage: 'IN_PROGRESS' }, { member: true });
    await service.moveStage('x1', { stage: 'ANALYSIS', note: 'Samples in' }, who(role_enum.EMPLOYEE, 'owner'));
    expect((prisma.rnd_experiments as { updateMany: Mock }).updateMany.mock.calls[0]![0]).toMatchObject({ where: { stage: 'IN_PROGRESS' }, data: { stage: 'ANALYSIS' } });
    expect((prisma.rnd_experiment_updates as { create: Mock }).create.mock.calls[0]![0]).toMatchObject({ data: { kind: 'STAGE', from_stage: 'IN_PROGRESS', to_stage: 'ANALYSIS' } });
    expect(audit(prisma)[0]).toMatchObject({ action: 'EXPERIMENT_STAGE_CHANGED', entity: 'rnd_experiments' });
  });

  it('refuses a skipped stage and a conclusion nobody approved', async () => {
    await expect(build({ stage: 'PLANNED' }, { member: true }).service.moveStage('x1', { stage: 'ANALYSIS' }, who(role_enum.EMPLOYEE, 'owner'))).rejects.toBeInstanceOf(BadRequestException);
    await expect(build({ stage: 'ANALYSIS' }, { member: true }).service.moveStage('x1', { stage: 'CONCLUDED' }, who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/approved/);
    await expect(build({ stage: 'ANALYSIS', review_state: 'APPROVED' }, { member: true }).service.moveStage('x1', { stage: 'CONCLUDED' }, who(role_enum.EMPLOYEE, 'owner'))).resolves.toBeDefined();
  });

  it('is for the owner or oversight, not a team member', async () => {
    const { service } = build({ stage: 'IN_PROGRESS' }, { member: true, experimentMember: true });
    await expect(service.moveStage('x1', { stage: 'ANALYSIS' }, who(role_enum.EMPLOYEE, 'colleague'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('loses a race with a 409 and no history', async () => {
    const { service, prisma } = build({ stage: 'IN_PROGRESS' }, { member: true });
    (prisma.rnd_experiments as { updateMany: { mockResolvedValueOnce: (v: unknown) => void } }).updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.moveStage('x1', { stage: 'ANALYSIS' }, who(role_enum.EMPLOYEE, 'owner'))).rejects.toBeInstanceOf(ConflictException);
    expect((prisma.audit_logs as { create: Mock }).create.mock.calls).toHaveLength(0);
  });
});

describe('the review', () => {
  it('is submitted by the owner only, with findings and a conclusion, and tells the reviewers', async () => {
    const { service, prisma, notifications } = build({}, { member: true });
    await expect(service.submit('x1', who(role_enum.MD, 'boss'))).rejects.toBeInstanceOf(ForbiddenException);
    await service.submit('x1', who(role_enum.EMPLOYEE, 'owner'));
    expect(audit(prisma)[0]).toMatchObject({ action: 'EXPERIMENT_SUBMITTED' });
    expect((notifications.notifyMany.mock.calls[0]![0] as { entityType: string }[])[0]).toMatchObject({ entityType: 'experiment' });
    await expect(build({ findings: '' }, { member: true }).service.submit('x1', who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/findings/);
    await expect(build({ review_state: 'SUBMITTED' }, { member: true }).service.submit('x1', who(role_enum.EMPLOYEE, 'owner'))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('is decided by oversight, never by the owner or anyone else', async () => {
    for (const role of [role_enum.HOD, role_enum.EMPLOYEE, role_enum.ADMIN, role_enum.HR]) {
      await expect(build({ review_state: 'SUBMITTED' }, { member: true }).service.review('x1', { action: 'APPROVE' }, who(role, 'owner'))).rejects.toBeInstanceOf(ForbiddenException);
    }
    await expect(build({ review_state: 'SUBMITTED', owner_id: 'boss' }).service.review('x1', { action: 'APPROVE' }, who(role_enum.MD, 'boss'))).rejects.toThrow(/your own/);
  });

  it('approves, returns with a reason, and needs a comment to do so', async () => {
    const ok = build({ review_state: 'SUBMITTED' });
    await ok.service.review('x1', { action: 'APPROVE' }, who(role_enum.EA, 'ea'));
    expect(audit(ok.prisma)[0]).toMatchObject({ action: 'EXPERIMENT_APPROVED', user_id: 'ea' });
    await expect(build({ review_state: 'SUBMITTED' }).service.review('x1', { action: 'RETURN' }, who(role_enum.EA, 'ea'))).rejects.toThrow(/what needs to change/);
    const back = build({ review_state: 'SUBMITTED' });
    await back.service.review('x1', { action: 'RETURN', comment: 'Repeat run 3' }, who(role_enum.PA, 'pa'));
    expect(JSON.parse(audit(back.prisma)[0]!.new_value!)).toMatchObject({ review_state: 'RETURNED', reason: 'Repeat run 3' });
    expect((back.notifications.notifyMany.mock.calls[0]![0] as { recipientId: string }[]).map((n) => n.recipientId)).toEqual(['owner']);
  });

  it('refuses a write-up that is not waiting, and the second of two decisions', async () => {
    await expect(build({ review_state: 'DRAFT' }).service.review('x1', { action: 'APPROVE' }, who(role_enum.MD, 'md'))).rejects.toThrow(/no submitted write-up/);
    const race = build({ review_state: 'SUBMITTED' });
    (race.prisma.rnd_experiments as { updateMany: { mockResolvedValueOnce: (v: unknown) => void } }).updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(race.service.review('x1', { action: 'APPROVE' }, who(role_enum.MD, 'md'))).rejects.toBeInstanceOf(ConflictException);
  });

  it('locks the write-up under review and approved, and reopens it once returned', async () => {
    for (const state of ['SUBMITTED', 'APPROVED']) {
      await expect(build({ review_state: state }, { member: true }).service.update('x1', { findings: 'new' }, who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/locked/);
    }
    await expect(build({ review_state: 'RETURNED' }, { member: true }).service.update('x1', { findings: 'new' }, who(role_enum.EMPLOYEE, 'owner'))).resolves.toBeDefined();
  });
});

describe('creating, team and updates', () => {
  const dto = { projectId: 'p1', title: 'T', objective: 'o', hypothesis: 'h', expectedOutcome: 'e', ownerId: 'owner', memberIds: ['owner', 'm2'] };

  it('is for the roster and oversight, on an R&D project, with a roster owner and members', async () => {
    await expect(build({}, { member: false }).service.create(dto, who(role_enum.EMPLOYEE, 'rando'))).rejects.toBeInstanceOf(ForbiddenException);
    const noProject = build({}, { member: true, roster: ['owner', 'm2'] });
    (noProject.prisma.projects as { findFirst: { mockResolvedValueOnce: (v: unknown) => void } }).findFirst.mockResolvedValueOnce(null);
    await expect(noProject.service.create(dto, who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/R&D project/);
    await expect(build({}, { member: true, roster: ['owner'] }).service.create(dto, who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/R&D team/);
    const ok = build({}, { member: true, roster: ['owner', 'm2'] });
    await ok.service.create(dto, who(role_enum.EMPLOYEE, 'owner'));
    expect(audit(ok.prisma)[0]).toMatchObject({ action: 'EXPERIMENT_CREATED' });
    expect((ok.notifications.notifyMany.mock.calls[0]![0] as { recipientId: string }[]).map((n) => n.recipientId)).toEqual(['m2']);
  });

  it('refuses a due date before the start date', async () => {
    const { service } = build({}, { member: true, roster: ['owner', 'm2'] });
    await expect(service.create({ ...dto, startDate: '2026-12-10', dueDate: '2026-12-01' }, who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/before the start/);
  });

  it('lets any team member post an update and keeps outsiders out', async () => {
    await expect(build({}, { member: true, experimentMember: true }).service.addUpdate('x1', 'Run 2 done', who(role_enum.EMPLOYEE, 'colleague'))).resolves.toBeDefined();
    await expect(build({}, { member: true }).service.addUpdate('x1', 'x', who(role_enum.EMPLOYEE, 'stranger'))).rejects.toBeInstanceOf(NotFoundException);
    await expect(build({ stage: 'ARCHIVED' }, { member: true }).service.addUpdate('x1', 'x', who(role_enum.EMPLOYEE, 'owner'))).rejects.toThrow(/archived/);
  });

  it('records only the people who joined or left, and writes nothing for no change', async () => {
    const same = build({}, { member: true, roster: ['owner'] });
    await same.service.setMembers('x1', [], who(role_enum.EMPLOYEE, 'owner'));
    expect((same.prisma.audit_logs as { create: Mock }).create.mock.calls).toHaveLength(0);
    const change = build({}, { member: true, roster: ['owner', 'm2'] });
    await change.service.setMembers('x1', ['m2'], who(role_enum.EMPLOYEE, 'owner'));
    expect(audit(change.prisma)[0]).toMatchObject({ action: 'EXPERIMENT_TEAM_CHANGED' });
  });

  it('attaches files through the shared uploader, for the team only', async () => {
    const { service, documents } = build({}, { member: true, experimentMember: true });
    await service.addDocument('x1', { originalname: 'r.pdf' } as never, 'REPORT', 'run 1', who(role_enum.EMPLOYEE, 'colleague'));
    expect(documents.attach).toHaveBeenCalledWith('rnd_experiment', 'x1', expect.anything(), 'REPORT', 'run 1', expect.anything());
    await expect(build({}, { member: true }).service.addDocument('x1', undefined, 'REPORT', undefined, who(role_enum.EMPLOYEE, 'stranger'))).rejects.toBeInstanceOf(NotFoundException);
  });
});
