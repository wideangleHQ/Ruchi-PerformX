import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, notification_type_enum, role_enum } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { writeAudit } from '../../common/helpers/audit.helper';
import { attachUsers, lookupUsers } from '../../common/helpers/user-lookup.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { UploadedFile } from '../../common/types/uploaded-file.type';
import { DocumentsService } from '../documents/documents.service';
import { NotificationsService } from '../notifications/notifications.service';
import { budgetVariance } from './budget';
import { canEditBudget, canMove, total, PlanState } from './event-workflow';
import {
  DecideEventPlanDto,
  EventBudgetLineDto,
  SubmitEventPlanDto,
  UpdateEventBudgetLineDto,
  UpdateEventPlanDto,
} from './dto/event-plan.dto';

const money = (value: Prisma.Decimal | null | undefined) => (value === null || value === undefined ? null : value.toFixed(2));

/**
 * The budget and approval side of an event.
 *
 * An event with an `event_plans` row is under this workflow: its budget is the
 * sum of its lines, the MD approves it, and spending is checked against what
 * was approved (see `EventsService`, which calls `checkSpend`). An event
 * without a row predates the workflow and is left as it was until someone
 * starts a plan for it.
 *
 * Who may do what follows the module's existing rule rather than a new one:
 * the creator, a coordinator or the MD prepare and submit, and the MD decides.
 */
@Injectable()
export class EventPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly documents: DocumentsService,
  ) {}

  /** The plan with its lines, totals, approval history and files. `{ plan: null }` for an event older than the workflow. */
  async get(eventId: string, user: JwtPayload) {
    const event = await this.event(eventId);
    const plan = await this.prisma.event_plans.findUnique({ where: { event_id: eventId } });
    if (!plan) return { plan: null, event: { id: event.id, name: event.name } };

    const [lines, history, expenses, docs] = await Promise.all([
      this.prisma.event_budget_lines.findMany({ where: { event_id: eventId }, orderBy: { created_at: 'asc' } }),
      this.prisma.event_approvals.findMany({ where: { event_id: eventId }, orderBy: { created_at: 'desc' } }),
      this.prisma.event_expenses.findMany({ where: { event_id: eventId }, select: { amount: true } }),
      this.documents.list('event', eventId),
    ]);
    const people = await lookupUsers(this.prisma, [
      plan.owner_id,
      ...(plan.submitted_by_id ? [plan.submitted_by_id] : []),
      ...(plan.decided_by_id ? [plan.decided_by_id] : []),
    ]);
    const estimated = total(lines.map((l) => l.amount));
    return {
      event: { id: event.id, name: event.name },
      plan: {
        ...plan,
        approved_budget: money(plan.approved_budget),
        owner: people.get(plan.owner_id) ?? null,
        submitted_by: plan.submitted_by_id ? (people.get(plan.submitted_by_id) ?? null) : null,
        decided_by: plan.decided_by_id ? (people.get(plan.decided_by_id) ?? null) : null,
        estimated_total: estimated.toFixed(2),
        // Approved against actual is the comparison that matters once money is spent.
        spending: budgetVariance(plan.approved_budget, expenses.map((e) => e.amount)),
        can_edit_budget: canEditBudget(plan.state as PlanState),
      },
      lines: lines.map((l) => ({ ...l, amount: l.amount.toFixed(2) })),
      by_category: Object.entries(
        lines.reduce<Record<string, Prisma.Decimal>>((acc, l) => ({ ...acc, [l.category]: (acc[l.category] ?? new Prisma.Decimal(0)).plus(l.amount) }), {}),
      ).map(([category, amount]) => ({ category, amount: amount.toFixed(2) })),
      approvals: await attachUsers(this.prisma, history.map((h) => ({ ...h, budget_total: h.budget_total.toFixed(2) })), ['by_id']),
      documents: docs,
    };
  }

  /** Put a pre-workflow event under the workflow. Its old estimate becomes the first line. */
  async start(eventId: string, user: JwtPayload) {
    const event = await this.event(eventId);
    await this.assertCanManage(event.id, event.created_by_id, user);
    if (await this.prisma.event_plans.findUnique({ where: { event_id: eventId }, select: { id: true } })) {
      throw new ConflictException('This event already has a budget plan');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.createPlan(tx, event, user);
      await writeAudit(tx, { userId: user.sub, action: 'EVENT_PLAN_STARTED', entity: 'events', entityId: eventId, description: 'Budget plan started for an existing event' });
    });
    return this.get(eventId, user);
  }

  /** Used by event creation, in the same transaction as the event. */
  async createPlan(
    tx: Prisma.TransactionClient,
    event: { id: string; created_by_id: string; budget_estimated: Prisma.Decimal | null },
    user: JwtPayload,
    extra: { objectives?: string | undefined; departmentId?: string | undefined } = {},
  ) {
    await tx.event_plans.create({
      data: {
        event_id: event.id,
        owner_id: event.created_by_id,
        objectives: extra.objectives ?? null,
        department_id: extra.departmentId ?? null,
      },
    });
    if (event.budget_estimated && event.budget_estimated.greaterThan(0)) {
      await tx.event_budget_lines.create({
        data: { event_id: event.id, category: 'General', description: 'Initial estimate', amount: event.budget_estimated, created_by_id: user.sub },
      });
    }
  }

  async update(eventId: string, dto: UpdateEventPlanDto, user: JwtPayload) {
    const { event, plan } = await this.load(eventId, user);
    if (dto.ownerId && dto.ownerId !== plan.owner_id) {
      const owner = await this.prisma.users.findFirst({ where: { id: dto.ownerId, deleted_at: null, is_active: true }, select: { id: true } });
      if (!owner) throw new BadRequestException('That owner does not exist');
    }
    if (dto.departmentId) {
      const dept = await this.prisma.departments.findUnique({ where: { id: dto.departmentId }, select: { id: true } });
      if (!dept) throw new BadRequestException('That department does not exist');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.event_plans.update({
        where: { event_id: eventId },
        data: {
          ...(dto.objectives !== undefined && { objectives: dto.objectives }),
          ...(dto.departmentId !== undefined && { department_id: dto.departmentId }),
          ...(dto.ownerId !== undefined && { owner_id: dto.ownerId }),
          updated_at: new Date(),
        },
      });
      await writeAudit(tx, {
        userId: user.sub,
        action: 'EVENT_PLAN_UPDATED',
        entity: 'events',
        entityId: event.id,
        before: { objectives: plan.objectives, department_id: plan.department_id, owner_id: plan.owner_id },
        after: { ...(dto.objectives !== undefined && { objectives: dto.objectives }), ...(dto.departmentId !== undefined && { department_id: dto.departmentId }), ...(dto.ownerId !== undefined && { owner_id: dto.ownerId }) },
      });
    });
    return this.get(eventId, user);
  }

  // ---------------------------------------------------------------- lines

  async addLine(eventId: string, dto: EventBudgetLineDto, user: JwtPayload) {
    const { plan } = await this.load(eventId, user);
    this.assertEditable(plan.state as PlanState);
    this.assertAmount(dto.amount);
    await this.prisma.$transaction(async (tx) => {
      const line = await tx.event_budget_lines.create({
        data: {
          event_id: eventId,
          category: dto.category.trim(),
          description: dto.description.trim(),
          amount: dto.amount,
          vendor_id: dto.vendorId ?? null,
          vendor_name: dto.vendorName?.trim() || null,
          created_by_id: user.sub,
        },
      });
      await writeAudit(tx, { userId: user.sub, action: 'EVENT_BUDGET_LINE_ADDED', entity: 'events', entityId: eventId, after: { line: line.id, category: line.category, amount: dto.amount }, description: `${line.category}: ${line.description}` });
    });
    return this.get(eventId, user);
  }

  async updateLine(eventId: string, lineId: string, dto: UpdateEventBudgetLineDto, user: JwtPayload) {
    const { plan } = await this.load(eventId, user);
    this.assertEditable(plan.state as PlanState);
    if (dto.amount !== undefined) this.assertAmount(dto.amount);
    const line = await this.prisma.event_budget_lines.findFirst({ where: { id: lineId, event_id: eventId } });
    if (!line) throw new NotFoundException('Budget line not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.event_budget_lines.update({
        where: { id: lineId },
        data: {
          ...(dto.category !== undefined && { category: dto.category.trim() }),
          ...(dto.description !== undefined && { description: dto.description.trim() }),
          ...(dto.amount !== undefined && { amount: dto.amount }),
          ...(dto.vendorId !== undefined && { vendor_id: dto.vendorId }),
          ...(dto.vendorName !== undefined && { vendor_name: dto.vendorName.trim() || null }),
          updated_at: new Date(),
        },
      });
      await writeAudit(tx, {
        userId: user.sub,
        action: 'EVENT_BUDGET_LINE_CHANGED',
        entity: 'events',
        entityId: eventId,
        before: { line: lineId, category: line.category, description: line.description, amount: line.amount.toFixed(2) },
        after: { line: lineId, ...(dto.category !== undefined && { category: dto.category }), ...(dto.description !== undefined && { description: dto.description }), ...(dto.amount !== undefined && { amount: dto.amount }) },
      });
    });
    return this.get(eventId, user);
  }

  async removeLine(eventId: string, lineId: string, user: JwtPayload) {
    const { plan } = await this.load(eventId, user);
    this.assertEditable(plan.state as PlanState);
    const line = await this.prisma.event_budget_lines.findFirst({ where: { id: lineId, event_id: eventId } });
    if (!line) throw new NotFoundException('Budget line not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.event_budget_lines.delete({ where: { id: lineId } });
      await writeAudit(tx, { userId: user.sub, action: 'EVENT_BUDGET_LINE_REMOVED', entity: 'events', entityId: eventId, before: { line: lineId, category: line.category, description: line.description, amount: line.amount.toFixed(2) } });
    });
    return this.get(eventId, user);
  }

  // ------------------------------------------------------------- approval

  /**
   * Send the budget for a decision. Needs at least one line with money on it.
   * A budget that was already approved needs a reason: changing it is a new
   * request, and the approved figure stands as history.
   *
   * Throws `BadRequestException` for a move the workflow does not have, an
   * empty budget, or a missing reason; `ConflictException` if it moved on
   * while the caller was looking.
   */
  async submit(eventId: string, dto: SubmitEventPlanDto, user: JwtPayload) {
    const { event, plan } = await this.load(eventId, user);
    const from = plan.state as PlanState;
    if (!canMove(from, 'SUBMITTED')) throw new BadRequestException(`A budget that is ${from.toLowerCase()} cannot be submitted`);
    const lines = await this.prisma.event_budget_lines.findMany({ where: { event_id: eventId }, select: { amount: true } });
    const sum = total(lines.map((l) => l.amount));
    if (lines.length === 0 || sum.lessThanOrEqualTo(0)) throw new BadRequestException('Add at least one budget line with an amount before submitting');
    if (from === 'APPROVED' && !dto.comment?.trim()) throw new BadRequestException('Say why the approved budget has to change');

    const revision = plan.revision + (from === 'DRAFT' ? 0 : 1);
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.event_plans.updateMany({
        where: { event_id: eventId, state: from },
        data: { state: 'SUBMITTED', submitted_at: new Date(), submitted_by_id: user.sub, revision, updated_at: new Date() },
      });
      if (moved.count === 0) throw new ConflictException('The budget moved on while you were looking at it');
      await tx.event_approvals.create({
        data: { event_id: eventId, action: from === 'APPROVED' ? 'CHANGE_REQUESTED' : 'SUBMITTED', by_id: user.sub, comment: dto.comment?.trim() || null, budget_total: sum, revision },
      });
      await writeAudit(tx, {
        userId: user.sub,
        action: 'EVENT_BUDGET_SUBMITTED',
        entity: 'events',
        entityId: eventId,
        before: { state: from },
        after: { state: 'SUBMITTED', budget_total: sum.toFixed(2), revision },
        reason: dto.comment?.trim() || null,
        description: from === 'APPROVED' ? 'Budget change requested' : 'Budget submitted for approval',
      });
    });

    const approvers = await this.prisma.users.findMany({ where: { role: role_enum.MD, is_active: true, deleted_at: null, id: { not: user.sub } }, select: { id: true } });
    await this.notifications.notifyMany(
      approvers.map((a) => ({
        recipientId: a.id,
        type: notification_type_enum.REVIEW_REQUESTED,
        title: 'Event budget awaiting approval',
        message: `${event.name}: ${sum.toFixed(2)}${from === 'APPROVED' ? ' (change request)' : ''}`,
        entityType: 'event' as const,
        entityId: eventId,
      })),
    );
    return this.get(eventId, user);
  }

  /**
   * The MD's decision. Approving fixes the approved budget at the sum of the
   * lines as they stand and copies it to the event's estimate, so the existing
   * budget report reads the approved figure. Rejecting or returning needs a
   * comment.
   *
   * Throws `ForbiddenException` for anyone but the MD, `BadRequestException`
   * for a plan that is not waiting, and `ConflictException` when two decisions
   * arrive together: the second finds the state already changed.
   */
  async decide(eventId: string, dto: DecideEventPlanDto, user: JwtPayload) {
    if (user.role !== role_enum.MD) throw new ForbiddenException('Only the MD decides on an event budget');
    const { event, plan } = await this.load(eventId, user, true);
    if (plan.state !== 'SUBMITTED') throw new BadRequestException('There is no submitted budget to decide on');
    const to: PlanState = dto.action === 'APPROVE' ? 'APPROVED' : dto.action === 'REJECT' ? 'REJECTED' : 'RETURNED';
    const comment = dto.comment?.trim();
    if (to !== 'APPROVED' && !comment) throw new BadRequestException('Say what is wrong, so the owner knows what to change');

    const lines = await this.prisma.event_budget_lines.findMany({ where: { event_id: eventId }, select: { amount: true } });
    const sum = total(lines.map((l) => l.amount));
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.event_plans.updateMany({
        where: { event_id: eventId, state: 'SUBMITTED' },
        data: {
          state: to,
          decided_at: new Date(),
          decided_by_id: user.sub,
          decision_comment: comment ?? null,
          ...(to === 'APPROVED' && { approved_budget: sum }),
          updated_at: new Date(),
        },
      });
      if (moved.count === 0) throw new ConflictException('Somebody else has already decided on this budget');
      if (to === 'APPROVED') await tx.events.update({ where: { id: eventId }, data: { budget_estimated: sum } });
      await tx.event_approvals.create({
        data: { event_id: eventId, action: to, by_id: user.sub, comment: comment ?? null, budget_total: sum, revision: plan.revision },
      });
      await writeAudit(tx, {
        userId: user.sub,
        action: `EVENT_BUDGET_${to}`,
        entity: 'events',
        entityId: eventId,
        before: { state: 'SUBMITTED', approved_budget: money(plan.approved_budget) },
        after: { state: to, ...(to === 'APPROVED' && { approved_budget: sum.toFixed(2) }) },
        reason: comment ?? null,
        description: to === 'APPROVED' ? 'Budget approved' : to === 'REJECTED' ? 'Budget rejected' : 'Budget returned for correction',
      });
    });

    const recipients = [...new Set([plan.owner_id, plan.submitted_by_id].filter((id): id is string => !!id && id !== user.sub))];
    await this.notifications.notifyMany(
      recipients.map((recipientId) => ({
        recipientId,
        type: notification_type_enum.REMARKS_ADDED,
        title: `Event budget ${to === 'APPROVED' ? 'approved' : to === 'REJECTED' ? 'rejected' : 'returned for correction'}`,
        message: `${event.name}${comment ? `: ${comment}` : ''}`,
        entityType: 'event' as const,
        entityId: eventId,
      })),
    );
    return this.get(eventId, user);
  }

  // ------------------------------------------------------------ documents

  async addDocument(eventId: string, file: UploadedFile | undefined, kind: string, note: string | undefined, user: JwtPayload) {
    await this.load(eventId, user, false, true);
    return this.documents.attach('event', eventId, file, kind, note, user);
  }

  async listDocuments(eventId: string, user: JwtPayload) {
    await this.event(eventId);
    return this.documents.list('event', eventId);
  }

  async removeDocument(eventId: string, documentId: string, user: JwtPayload) {
    const event = await this.event(eventId);
    await this.assertCanManage(event.id, event.created_by_id, user);
    return this.documents.remove('event', eventId, documentId, (by) => by === user.sub || user.role === role_enum.MD || event.created_by_id === user.sub, user);
  }

  // -------------------------------------------------------------- helpers

  private async event(id: string) {
    const event = await this.prisma.events.findUnique({ where: { id } });
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  /** The event and its plan, after checking the caller may manage the event. */
  private async load(eventId: string, user: JwtPayload, decision = false, planOptional = false) {
    const event = await this.event(eventId);
    if (!decision) await this.assertCanManage(event.id, event.created_by_id, user);
    const plan = await this.prisma.event_plans.findUnique({ where: { event_id: eventId } });
    if (!plan && !planOptional) throw new BadRequestException('This event has no budget plan yet. Start one first.');
    return { event, plan: plan as NonNullable<typeof plan> };
  }

  /** Events are company wide to read; changing them is for the creator, a coordinator or the MD. */
  private async assertCanManage(eventId: string, createdBy: string, user: JwtPayload) {
    if (user.role === role_enum.MD || createdBy === user.sub) return;
    const coordinator = await this.prisma.event_coordinators.findFirst({ where: { event_id: eventId, user_id: user.sub }, select: { id: true } });
    if (!coordinator) throw new ForbiddenException('Only the event coordinators can do this');
  }

  private assertEditable(state: PlanState) {
    if (!canEditBudget(state)) throw new BadRequestException('The budget is waiting for a decision and cannot be changed');
  }


  private assertAmount(amount: string) {
    if (new Prisma.Decimal(amount).lessThanOrEqualTo(0)) throw new BadRequestException('A budget line must be more than zero');
  }
}
