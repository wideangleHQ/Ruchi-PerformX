import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, notification_type_enum, role_enum } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { writeAudit } from '../../common/helpers/audit.helper';
import { attachUsers, lookupUsers } from '../../common/helpers/user-lookup.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { UploadedFile } from '../../common/types/uploaded-file.type';
import { DocumentsService } from '../documents/documents.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateExperimentDto,
  ExperimentListQueryDto,
  MoveStageDto,
  ReviewExperimentDto,
  UpdateExperimentDto,
} from './dto/experiment.dto';
import {
  ReviewState, Stage, canEditWriteUp, canMoveReview, canMoveStage, stageBlocker, submissionBlocker,
} from './rnd-experiment-rules';
import { OVERSIGHT_ROLES } from './rnd-visibility';
import { RndService } from './rnd.service';

type Experiment = Prisma.rnd_experimentsGetPayload<object>;

const day = (value?: string) => (value ? new Date(`${value.slice(0, 10)}T00:00:00.000Z`) : undefined);
const PRIORITY_RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };

/**
 * Experiments inside R&D projects: a board of stages, a write-up that goes
 * through review, an append-only log of what happened, and files.
 *
 * Who sees what follows the module's existing rule. The oversight roles (MD,
 * EA, PA) see everything. A person on the R&D roster sees the experiments they
 * own, started or were added to. Everyone else sees none, and the answer for a
 * record they may not read is the same 404 as for one that does not exist, so
 * ids cannot be probed.
 */
@Injectable()
export class RndExperimentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rnd: RndService,
    private readonly notifications: NotificationsService,
    private readonly documents: DocumentsService,
  ) {}

  private isOversight = (user: JwtPayload) => OVERSIGHT_ROLES.includes(user.role);

  /** The experiments the caller may read, filtered, sorted and paged on the server. */
  async list(query: ExperimentListQueryDto, user: JwtPayload) {
    const where = await this.visible(user);
    if (!where) return { data: [], total: 0, page: 1, limit: query.limit ?? 50, hasMore: false };
    const and: Prisma.rnd_experimentsWhereInput[] = [{ deleted_at: null }, where];
    if (query.project_id) and.push({ project_id: query.project_id });
    if (query.stage) and.push({ stage: query.stage });
    if (query.priority) and.push({ priority: query.priority });
    if (query.owner_id) and.push({ owner_id: query.owner_id });
    if (query.review_state) and.push({ review_state: query.review_state });
    const q = query.q?.trim();
    if (q) and.push({ OR: [{ title: { contains: q, mode: 'insensitive' } }, { objective: { contains: q, mode: 'insensitive' } }, { hypothesis: { contains: q, mode: 'insensitive' } }] });

    const dir = query.order ?? 'desc';
    const orderBy: Prisma.rnd_experimentsOrderByWithRelationInput[] = [
      query.sort === 'title' ? { title: dir } : query.sort === 'due' ? { due_date: dir } : { updated_at: dir },
      { id: 'asc' },
    ];
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const [rows, total] = await Promise.all([
      this.prisma.rnd_experiments.findMany({ where: { AND: and }, orderBy, skip: (page - 1) * limit, take: limit }),
      this.prisma.rnd_experiments.count({ where: { AND: and } }),
    ]);
    const sorted = query.sort === 'priority' ? [...rows].sort((a, b) => (PRIORITY_RANK[b.priority] ?? 0) - (PRIORITY_RANK[a.priority] ?? 0)) : rows;
    const projects = await this.projectNames(sorted.map((r) => r.project_id));
    const withOwners = await attachUsers(this.prisma, sorted, ['owner_id']);
    return {
      data: withOwners.map((row) => ({ ...row, project: projects.get(row.project_id) ?? null })),
      total,
      page,
      limit,
      hasMore: page * limit < total,
    };
  }

  /** One experiment with its team, project, log and files. Throws `NotFoundException` unless the caller may read it. */
  async get(id: string, user: JwtPayload) {
    const exp = await this.readable(id, user);
    const [members, updates, docs, projects] = await Promise.all([
      this.prisma.rnd_experiment_members.findMany({ where: { experiment_id: id } }),
      this.prisma.rnd_experiment_updates.findMany({ where: { experiment_id: id }, orderBy: { created_at: 'desc' } }),
      this.documents.list('rnd_experiment', id),
      this.projectNames([exp.project_id]),
    ]);
    const [owner, reviewer] = await Promise.all([
      lookupUsers(this.prisma, [exp.owner_id, ...(exp.reviewed_by_id ? [exp.reviewed_by_id] : [])]),
      Promise.resolve(null),
    ]);
    void reviewer;
    return {
      ...exp,
      project: projects.get(exp.project_id) ?? null,
      owner: owner.get(exp.owner_id) ?? null,
      reviewed_by: exp.reviewed_by_id ? (owner.get(exp.reviewed_by_id) ?? null) : null,
      members: await attachUsers(this.prisma, members, ['user_id']),
      updates: await attachUsers(this.prisma, updates, ['author_id']),
      documents: docs,
      permissions: {
        edit_plan: this.isOversight(user) || exp.owner_id === user.sub,
        edit_write_up: (this.isOversight(user) || exp.owner_id === user.sub) && canEditWriteUp(exp.review_state as ReviewState, exp.stage as Stage),
        review: this.isOversight(user) && exp.owner_id !== user.sub && exp.review_state === 'SUBMITTED',
        submit: exp.owner_id === user.sub && canMoveReview(exp.review_state as ReviewState, 'SUBMITTED'),
      },
    };
  }

  /**
   * Start an experiment. The oversight roles and people on the R&D roster may;
   * the project must be an R&D project; the owner and members must be on the
   * roster or oversight, because they will be reading R&D material.
   */
  async create(dto: CreateExperimentDto, user: JwtPayload) {
    if (!this.isOversight(user) && !(await this.rnd.isMember(user.sub))) throw new ForbiddenException('Only the R&D team can start an experiment');
    const project = await this.prisma.projects.findFirst({ where: { id: dto.projectId, is_rnd: true, deleted_at: null }, select: { id: true } });
    if (!project) throw new BadRequestException('Choose an R&D project that exists');
    const people = [...new Set([dto.ownerId, ...(dto.memberIds ?? [])])];
    await this.assertEligible(people);
    this.assertDates(day(dto.startDate), day(dto.dueDate));

    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.rnd_experiments.create({
        data: {
          project_id: dto.projectId,
          title: dto.title.trim(),
          objective: dto.objective.trim(),
          hypothesis: dto.hypothesis.trim(),
          expected_outcome: dto.expectedOutcome.trim(),
          priority: dto.priority ?? 'MEDIUM',
          owner_id: dto.ownerId,
          start_date: day(dto.startDate) ?? null,
          due_date: day(dto.dueDate) ?? null,
          created_by_id: user.sub,
        },
      });
      const members = (dto.memberIds ?? []).filter((id) => id !== dto.ownerId);
      if (members.length) await tx.rnd_experiment_members.createMany({ data: members.map((id) => ({ experiment_id: row.id, user_id: id, added_by_id: user.sub })), skipDuplicates: true });
      await tx.rnd_experiment_updates.create({ data: { experiment_id: row.id, author_id: user.sub, kind: 'CREATED', note: 'Experiment created', to_stage: 'PLANNED' } });
      await writeAudit(tx, { userId: user.sub, action: 'EXPERIMENT_CREATED', entity: 'rnd_experiments', entityId: row.id, after: { title: row.title, project_id: row.project_id, owner_id: row.owner_id, members }, description: `Experiment "${row.title}" created` });
      return row;
    });
    await this.tell([dto.ownerId, ...(dto.memberIds ?? [])], user.sub, created, 'Added to an experiment', created.title);
    return this.get(created.id, user);
  }

  /**
   * Change the plan (title, objective, owner, dates) or the write-up
   * (findings, observations, conclusion). The write-up is locked while it is in
   * review and after approval; sending it back is what reopens it.
   */
  async update(id: string, dto: UpdateExperimentDto, user: JwtPayload) {
    const exp = await this.readable(id, user);
    this.assertOwnerOrOversight(exp, user);
    const writeUp = dto.findings !== undefined || dto.observations !== undefined || dto.conclusion !== undefined || dto.hypothesis !== undefined || dto.objective !== undefined || dto.expectedOutcome !== undefined;
    if (writeUp && !canEditWriteUp(exp.review_state as ReviewState, exp.stage as Stage)) {
      throw new BadRequestException(exp.stage === 'ARCHIVED' ? 'An archived experiment cannot be edited' : 'The write-up is locked while it is under review or approved');
    }
    if (dto.ownerId && dto.ownerId !== exp.owner_id) await this.assertEligible([dto.ownerId]);
    this.assertDates(dto.startDate !== undefined ? day(dto.startDate) : (exp.start_date ?? undefined), dto.dueDate !== undefined ? day(dto.dueDate) : (exp.due_date ?? undefined));

    const map: Record<string, [unknown, unknown]> = {
      title: [exp.title, dto.title?.trim()],
      objective: [exp.objective, dto.objective?.trim()],
      hypothesis: [exp.hypothesis, dto.hypothesis?.trim()],
      expected_outcome: [exp.expected_outcome, dto.expectedOutcome?.trim()],
      priority: [exp.priority, dto.priority],
      owner_id: [exp.owner_id, dto.ownerId],
      findings: [exp.findings, dto.findings],
      observations: [exp.observations, dto.observations],
      conclusion: [exp.conclusion, dto.conclusion],
    };
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const [key, [was, now]] of Object.entries(map)) {
      if (now !== undefined && String(was ?? '') !== String(now)) {
        before[key] = key === 'findings' || key === 'observations' || key === 'conclusion' ? (was ? 'written' : null) : was;
        after[key] = key === 'findings' || key === 'observations' || key === 'conclusion' ? 'updated' : now;
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.rnd_experiments.update({
        where: { id },
        data: {
          ...(dto.title !== undefined && { title: dto.title.trim() }),
          ...(dto.objective !== undefined && { objective: dto.objective.trim() }),
          ...(dto.hypothesis !== undefined && { hypothesis: dto.hypothesis.trim() }),
          ...(dto.expectedOutcome !== undefined && { expected_outcome: dto.expectedOutcome.trim() }),
          ...(dto.priority !== undefined && { priority: dto.priority }),
          ...(dto.ownerId !== undefined && { owner_id: dto.ownerId }),
          ...(dto.startDate !== undefined && { start_date: dto.startDate ? new Date(`${dto.startDate.slice(0, 10)}T00:00:00.000Z`) : null }),
          ...(dto.dueDate !== undefined && { due_date: dto.dueDate ? new Date(`${dto.dueDate.slice(0, 10)}T00:00:00.000Z`) : null }),
          ...(dto.findings !== undefined && { findings: dto.findings }),
          ...(dto.observations !== undefined && { observations: dto.observations }),
          ...(dto.conclusion !== undefined && { conclusion: dto.conclusion }),
          updated_at: new Date(),
        },
      });
      if (Object.keys(after).length > 0) {
        await writeAudit(tx, { userId: user.sub, action: dto.ownerId && dto.ownerId !== exp.owner_id ? 'EXPERIMENT_OWNER_CHANGED' : 'EXPERIMENT_UPDATED', entity: 'rnd_experiments', entityId: id, before, after });
      }
    });
    return this.get(id, user);
  }

  /** Move the work along the board. Throws `BadRequestException` for a move the stages do not allow. */
  async moveStage(id: string, dto: MoveStageDto, user: JwtPayload) {
    const exp = await this.readable(id, user);
    this.assertOwnerOrOversight(exp, user);
    const from = exp.stage as Stage;
    const to = dto.stage as Stage;
    if (!canMoveStage(from, to)) throw new BadRequestException(`An experiment cannot go from ${from.toLowerCase().replace('_', ' ')} to ${to.toLowerCase().replace('_', ' ')}`);
    const blocked = stageBlocker(to, exp.review_state as ReviewState);
    if (blocked) throw new BadRequestException(blocked);

    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.rnd_experiments.updateMany({ where: { id, stage: from, deleted_at: null }, data: { stage: to, updated_at: new Date() } });
      if (moved.count === 0) throw new ConflictException('The experiment moved on while you were looking at it');
      await tx.rnd_experiment_updates.create({ data: { experiment_id: id, author_id: user.sub, kind: 'STAGE', note: dto.note?.trim() || null, from_stage: from, to_stage: to } });
      await writeAudit(tx, { userId: user.sub, action: 'EXPERIMENT_STAGE_CHANGED', entity: 'rnd_experiments', entityId: id, before: { stage: from }, after: { stage: to }, reason: dto.note?.trim() || null });
    });
    return this.get(id, user);
  }

  /** A progress note. Members can write one; it is never edited or removed. */
  async addUpdate(id: string, note: string, user: JwtPayload) {
    const exp = await this.readable(id, user);
    await this.assertCanContribute(exp, user);
    if (exp.stage === 'ARCHIVED') throw new BadRequestException('An archived experiment takes no updates');
    await this.prisma.$transaction(async (tx) => {
      await tx.rnd_experiment_updates.create({ data: { experiment_id: id, author_id: user.sub, kind: 'UPDATE', note: note.trim() } });
      await tx.rnd_experiments.update({ where: { id }, data: { updated_at: new Date() } });
      await writeAudit(tx, { userId: user.sub, action: 'EXPERIMENT_UPDATE_POSTED', entity: 'rnd_experiments', entityId: id, description: note.trim().slice(0, 140) });
    });
    return this.get(id, user);
  }

  /** Replace the team. The owner is always on it and is not listed twice. */
  async setMembers(id: string, memberIds: string[], user: JwtPayload) {
    const exp = await this.readable(id, user);
    this.assertOwnerOrOversight(exp, user);
    const wanted = [...new Set(memberIds)].filter((m) => m !== exp.owner_id);
    await this.assertEligible(wanted);
    const current = await this.prisma.rnd_experiment_members.findMany({ where: { experiment_id: id }, select: { user_id: true } });
    const had = current.map((c) => c.user_id);
    const added = wanted.filter((w) => !had.includes(w));
    const removed = had.filter((h) => !wanted.includes(h));
    if (added.length === 0 && removed.length === 0) return this.get(id, user);
    await this.prisma.$transaction(async (tx) => {
      if (removed.length) await tx.rnd_experiment_members.deleteMany({ where: { experiment_id: id, user_id: { in: removed } } });
      if (added.length) await tx.rnd_experiment_members.createMany({ data: added.map((u) => ({ experiment_id: id, user_id: u, added_by_id: user.sub })), skipDuplicates: true });
      await writeAudit(tx, { userId: user.sub, action: 'EXPERIMENT_TEAM_CHANGED', entity: 'rnd_experiments', entityId: id, before: { members: had }, after: { members: wanted } });
    });
    await this.tell(added, user.sub, exp, 'Added to an experiment', exp.title);
    return this.get(id, user);
  }

  /** Send the write-up for review. Needs findings and a conclusion, and a stage past planning. */
  async submit(id: string, user: JwtPayload) {
    const exp = await this.readable(id, user);
    if (exp.owner_id !== user.sub) throw new ForbiddenException('Only the experiment owner submits it for review');
    const from = exp.review_state as ReviewState;
    if (!canMoveReview(from, 'SUBMITTED')) throw new BadRequestException(`A write-up that is ${from.toLowerCase()} cannot be submitted`);
    const blocker = submissionBlocker({ findings: exp.findings, conclusion: exp.conclusion, stage: exp.stage as Stage });
    if (blocker) throw new BadRequestException(blocker);

    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.rnd_experiments.updateMany({ where: { id, review_state: from }, data: { review_state: 'SUBMITTED', submitted_at: new Date(), updated_at: new Date() } });
      if (moved.count === 0) throw new ConflictException('The experiment moved on while you were looking at it');
      await tx.rnd_experiment_updates.create({ data: { experiment_id: id, author_id: user.sub, kind: 'REVIEW', note: 'Submitted for review' } });
      await writeAudit(tx, { userId: user.sub, action: 'EXPERIMENT_SUBMITTED', entity: 'rnd_experiments', entityId: id, before: { review_state: from }, after: { review_state: 'SUBMITTED' }, description: 'Findings submitted for review' });
    });
    const reviewers = await this.prisma.users.findMany({ where: { role: { in: OVERSIGHT_ROLES }, is_active: true, deleted_at: null, id: { not: user.sub } }, select: { id: true } });
    await this.tell(reviewers.map((r) => r.id), user.sub, exp, 'Experiment findings awaiting review', exp.title, notification_type_enum.REVIEW_REQUESTED);
    return this.get(id, user);
  }

  /**
   * The oversight team's decision. Not by the experiment's own owner, and only
   * on a submitted write-up; a rejection or return needs a comment. The first
   * decision wins: a second one finds the state already changed.
   */
  async review(id: string, dto: ReviewExperimentDto, user: JwtPayload) {
    if (!this.isOversight(user)) throw new ForbiddenException('Only the R&D oversight team reviews experiments');
    const exp = await this.readable(id, user);
    if (exp.owner_id === user.sub) throw new ForbiddenException('You cannot review your own experiment');
    if (exp.review_state !== 'SUBMITTED') throw new BadRequestException('There is no submitted write-up to review');
    const to: ReviewState = dto.action === 'APPROVE' ? 'APPROVED' : dto.action === 'RETURN' ? 'RETURNED' : 'REJECTED';
    const comment = dto.comment?.trim();
    if (to !== 'APPROVED' && !comment) throw new BadRequestException('Say what needs to change');

    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.rnd_experiments.updateMany({
        where: { id, review_state: 'SUBMITTED' },
        data: { review_state: to, reviewed_by_id: user.sub, reviewed_at: new Date(), review_comment: comment ?? null, updated_at: new Date() },
      });
      if (moved.count === 0) throw new ConflictException('Somebody else has already reviewed this');
      await tx.rnd_experiment_updates.create({ data: { experiment_id: id, author_id: user.sub, kind: 'REVIEW', note: `${to === 'APPROVED' ? 'Approved' : to === 'RETURNED' ? 'Returned for correction' : 'Rejected'}${comment ? `: ${comment}` : ''}` } });
      await writeAudit(tx, { userId: user.sub, action: `EXPERIMENT_${to}`, entity: 'rnd_experiments', entityId: id, before: { review_state: 'SUBMITTED' }, after: { review_state: to }, reason: comment ?? null, description: to === 'APPROVED' ? 'Findings approved' : to === 'RETURNED' ? 'Returned for correction' : 'Findings rejected' });
    });
    await this.tell([exp.owner_id], user.sub, exp, `Experiment ${to === 'APPROVED' ? 'approved' : to === 'RETURNED' ? 'returned for correction' : 'rejected'}`, `${exp.title}${comment ? `: ${comment}` : ''}`, notification_type_enum.REMARKS_ADDED);
    return this.get(id, user);
  }

  // ------------------------------------------------------------ documents

  async addDocument(id: string, file: UploadedFile | undefined, kind: string, note: string | undefined, user: JwtPayload) {
    const exp = await this.readable(id, user);
    await this.assertCanContribute(exp, user);
    return this.documents.attach('rnd_experiment', id, file, kind, note, user);
  }

  async listDocuments(id: string, user: JwtPayload) {
    await this.readable(id, user);
    return this.documents.list('rnd_experiment', id);
  }

  async removeDocument(id: string, documentId: string, user: JwtPayload) {
    const exp = await this.readable(id, user);
    await this.assertCanContribute(exp, user);
    return this.documents.remove('rnd_experiment', id, documentId, (by) => by === user.sub || exp.owner_id === user.sub || this.isOversight(user), user);
  }

  // -------------------------------------------------------------- helpers

  /** The where clause for what the caller may read, or null for nothing. */
  private async visible(user: JwtPayload): Promise<Prisma.rnd_experimentsWhereInput | null> {
    if (this.isOversight(user)) return {};
    if (!(await this.rnd.isMember(user.sub))) return null;
    const mine = await this.prisma.rnd_experiment_members.findMany({ where: { user_id: user.sub }, select: { experiment_id: true } });
    return { OR: [{ owner_id: user.sub }, { created_by_id: user.sub }, { id: { in: mine.map((m) => m.experiment_id) } }] };
  }

  private async readable(id: string, user: JwtPayload): Promise<Experiment> {
    const exp = await this.prisma.rnd_experiments.findFirst({ where: { id, deleted_at: null } });
    if (!exp) throw new NotFoundException('Experiment not found');
    if (this.isOversight(user)) return exp;
    if (!(await this.rnd.isMember(user.sub))) throw new NotFoundException('Experiment not found');
    const involved = exp.owner_id === user.sub || exp.created_by_id === user.sub || (await this.prisma.rnd_experiment_members.findFirst({ where: { experiment_id: id, user_id: user.sub }, select: { id: true } }));
    if (!involved) throw new NotFoundException('Experiment not found');
    return exp;
  }

  private assertOwnerOrOversight(exp: Experiment, user: JwtPayload) {
    if (!this.isOversight(user) && exp.owner_id !== user.sub) throw new ForbiddenException('Only the experiment owner or the R&D oversight team can do this');
  }

  /** Owner, a team member, or oversight. */
  private async assertCanContribute(exp: Experiment, user: JwtPayload) {
    if (this.isOversight(user) || exp.owner_id === user.sub) return;
    const member = await this.prisma.rnd_experiment_members.findFirst({ where: { experiment_id: exp.id, user_id: user.sub }, select: { id: true } });
    if (!member) throw new ForbiddenException('Only the experiment team can do this');
  }

  /** Everyone named has to exist, be active, and be on the R&D roster or oversight. */
  private async assertEligible(ids: string[]) {
    if (ids.length === 0) return;
    const [users, roster] = await Promise.all([
      this.prisma.users.findMany({ where: { id: { in: ids }, deleted_at: null, is_active: true }, select: { id: true, role: true } }),
      this.prisma.rnd_team_members.findMany({ where: { user_id: { in: ids } }, select: { user_id: true } }),
    ]);
    const onRoster = new Set(roster.map((r) => r.user_id));
    const eligible = users.filter((u) => onRoster.has(u.id) || OVERSIGHT_ROLES.includes(u.role as role_enum));
    if (eligible.length !== ids.length) throw new BadRequestException('Everyone on an experiment has to be on the R&D team');
  }

  private assertDates(start?: Date, due?: Date) {
    if (start && due && due < start) throw new BadRequestException('The due date is before the start date');
  }

  private async projectNames(ids: string[]) {
    const rows = await this.prisma.projects.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, title: true, project_code: true } });
    return new Map(rows.map((r) => [r.id, r]));
  }

  private tell(
    recipients: string[],
    actor: string,
    exp: Pick<Experiment, 'id'>,
    title: string,
    message: string,
    type: notification_type_enum = notification_type_enum.RND_TEAM_ADDED,
  ) {
    const ids = [...new Set(recipients)].filter((r) => r !== actor);
    return this.notifications.notifyMany(ids.map((recipientId) => ({ recipientId, type, title, message, entityType: 'experiment' as const, entityId: exp.id })));
  }
}
