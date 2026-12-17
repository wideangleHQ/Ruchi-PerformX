import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  kpi_direction_enum,
  kpi_mode_enum,
  kpi_scope_enum,
  kpi_scoring_method_enum,
  kpi_status_enum,
  notification_type_enum,
} from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { DepartmentScopeService } from '../../common/services/department-scope.service';
import { attachUsers } from '../../common/helpers/user-lookup.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { writeAudit } from '../../common/helpers/audit.helper';
import { NotificationsService } from '../notifications/notifications.service';
import {
  isRestrictedFromDigitalMarketing,
  isDigitalMarketingDepartment,
} from '../../common/helpers/department-restriction.helper';

import { CreateKpiDto } from './dto/create-kpi.dto';
import {
  ChangeKpiStatusDto,
  UpdateKpiDto,
} from './dto/update-kpi.dto';
import {
  CreateKpiMessageDto,
  CreateKpiRevisionDto,
  RecordKpiUpdateDto,
  SetKpiContributionsDto,
} from './dto/kpi-progress.dto';
import {
  AllocationQueryDto,
  KpiAnalyticsQueryDto,
  KpiFilterDto,
  PsScoreQueryDto,
  ScoreSearchDto,
} from './dto/kpi-query.dto';
import {
  ALLOCATING_STATUSES,
  PERMITTED_ALLOCATION,
  WEIGHT_TOLERANCE,
  acceptsProgress,
  allocation,
  canActOnDepartment,
  isAuthority,
  isCountable,
  isLegalMove,
  submittedStatus,
} from './kpi-lifecycle';
import { searchUnits } from './kpi-units';
import {
  WEIGHT_MANAGER_ROLES,
  allocatingWhere,
  describeSet,
  rebalanceSet,
  saveDistribution,
} from './kpi-weights';
import { SetKpiWeightsDto } from './dto/kpi-weights.dto';
import {
  KpiScoringConfig,
  PsScoreInput,
  binaryAchievement,
  kpiScore,
  milestoneAchievement,
  psScore,
  quantitativeAchievement,
  ratingAchievement,
} from './kpi-scoring';

/**
 * What each measurement mode requires, in one table rather than four branches
 * repeated across create, update, and the update endpoint.
 *
 * The combinations are not arbitrary: a binary outcome has no unit because
 * "completed" is not a quantity, and a rating has no target because the whole
 * point of the mode is that a fair numeric target was not available.
 */
const MODE_RULES: Record<
  kpi_mode_enum,
  {
    methods: kpi_scoring_method_enum[];
    needsTarget: boolean;
    needsDirection: boolean;
    needsMilestones: boolean;
  }
> = {
  QUANTITATIVE: {
    methods: ['DIRECT', 'THRESHOLD'],
    needsTarget: true,
    needsDirection: true,
    needsMilestones: false,
  },
  BINARY: {
    methods: ['DIRECT', 'THRESHOLD'],
    needsTarget: false,
    needsDirection: false,
    needsMilestones: false,
  },
  MILESTONE: {
    methods: ['MILESTONE'],
    needsTarget: false,
    needsDirection: false,
    needsMilestones: true,
  },
  RATING: {
    methods: ['RATING'],
    needsTarget: false,
    needsDirection: false,
    needsMilestones: false,
  },
};

/** `@db.Date` columns are UTC midnight, so DTO strings are parsed as UTC and
 * a target set in IST does not slide a day on a server elsewhere. */
function toDateOnly(value: string): Date {
  return new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
}

/** Prisma hands Decimal back as an object; every caller here wants a number. */
function num(value: Prisma.Decimal | null): number | null {
  return value === null ? null : Number(value);
}

@Injectable()
export class KpiService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly departmentScope: DepartmentScopeService,
    private readonly notifications: NotificationsService,
  ) {}

  // ------------------------------------------------------------ creation

  /**
   * Create a KPI with the status its creator's role earns, and attach its
   * milestones and contribution shares.
   *
   * An authority's KPI lands in PUBLISHED with no approval step, anyone else's
   * in PENDING_APPROVAL, and either in DRAFT when `save_as_draft` is set. An
   * INDIVIDUAL KPI with no owner is the caller's own. One with somebody else as
   * owner is an assignment: MD, EA, and PA may assign to anyone, HOD and
   * Department Controller only inside their departments, and an employee to
   * nobody.
   *
   * Throws `ForbiddenException` for an employee creating anything but their own
   * KPI, or an authority reaching outside their departments. Throws
   * `BadRequestException` when the scope and its target do not agree, when the
   * mode and the scoring method are not a legal pair, when a milestone set does
   * not total 100, when contribution shares exceed 100, or when the weight does
   * not fit the owner's remaining allocation for the period. Throws
   * `NotFoundException` when the owner, department, or project named does not
   * exist.
   */
  async create(dto: CreateKpiDto, user: JwtPayload) {
    const ownerId =
      dto.scope === 'INDIVIDUAL' ? (dto.owner_user_id ?? user.sub) : dto.owner_user_id;
    const shaped: CreateKpiDto = { ...dto, ...(ownerId && { owner_user_id: ownerId }) };
    this.assertScopeShape(shaped);
    this.assertModeShape(dto.mode, dto.scoring_method, dto);

    if (dto.scope === 'INDIVIDUAL' && dto.weight !== undefined) {
      throw new BadRequestException(
        'The weight of an individual KPI is set by the system and edited by management',
      );
    }

    const ownKpi = dto.scope === 'INDIVIDUAL' && ownerId === user.sub;
    if (!ownKpi && !isAuthority(user.role)) {
      throw new ForbiddenException(
        'You can create your own KPIs. Assigning one to somebody else is for an HOD, a Department Controller, or the MD office.',
      );
    }

    const departmentId = await this.resolveDepartment(shaped);
    if (!ownKpi) {
      const scope = await this.departmentScope.resolveDepartmentScope(user);
      if (!canActOnDepartment(user.role, scope, departmentId)) {
        throw new ForbiddenException('That is outside your department');
      }
    }

    if (dto.project_id) {
      const project = await this.prisma.projects.findUnique({
        where: { id: dto.project_id },
        select: { id: true },
      });
      if (!project) throw new NotFoundException('Project not found');
    }

    const milestones = dto.milestones ?? [];
    if (milestones.length > 0) {
      const total = milestones.reduce((sum, m) => sum + m.weight, 0);
      if (Math.abs(total - 100) > WEIGHT_TOLERANCE) {
        throw new BadRequestException(
          `Milestone weights total ${total}%, they have to total 100%`,
        );
      }
    }
    this.assertShares(dto.contributions ?? []);

    const periodStart = toDateOnly(dto.period_start);
    const periodEnd = toDateOnly(dto.period_end);
    if (periodEnd < periodStart) {
      throw new BadRequestException('The period ends before it starts');
    }

    const status: kpi_status_enum = dto.save_as_draft
      ? 'DRAFT'
      : submittedStatus(user.role);

    await this.assertNoDuplicate(
      { owner_user_id: ownerId ?? null, department_id: departmentId, project_id: dto.project_id ?? null, scope: dto.scope },
      dto.name,
      periodStart,
      periodEnd,
    );

    const created = await this.prisma.$transaction(async (tx) => {
      const kpi = await tx.kpis.create({
        data: {
          scope: dto.scope,
          owner_user_id: ownerId ?? null,
          department_id: departmentId,
          project_id: dto.project_id ?? null,
          name: dto.name,
          description: dto.description ?? null,
          mode: dto.mode,
          unit_label: dto.unit_label ?? null,
          unit_symbol: dto.unit_symbol ?? null,
          target_value: dto.target_value ?? null,
          baseline_value: dto.baseline_value ?? null,
          direction: dto.direction ?? null,
          scoring_method: dto.scoring_method,
          scoring_config: (dto.scoring_config ?? undefined) as Prisma.InputJsonValue,
          // An individual KPI starts at 0 and takes its share from rebalanceSet below.
          weight: dto.scope === 'INDIVIDUAL' ? 0 : (dto.weight ?? 100),
          period: dto.period,
          period_start: periodStart,
          period_end: periodEnd,
          evidence_required: dto.evidence_required ?? false,
          // A rating is meaningless without somebody to give it.
          review_required: dto.mode === 'RATING' ? true : (dto.review_required ?? false),
          status,
          created_by_id: user.sub,
        },
      });

      if (milestones.length > 0) {
        await tx.kpi_milestones.createMany({
          data: milestones.map((milestone, index) => ({
            kpi_id: kpi.id,
            title: milestone.title,
            weight: milestone.weight,
            sequence: index,
          })),
        });
      }

      if (dto.contributions && dto.contributions.length > 0) {
        await tx.kpi_contributions.createMany({
          data: dto.contributions.map((entry) => ({
            kpi_id: kpi.id,
            user_id: entry.user_id,
            share: entry.share,
          })),
        });
      }

      const moved =
        kpi.owner_user_id && kpi.scope === 'INDIVIDUAL' && ALLOCATING_STATUSES.includes(kpi.status)
          ? await this.rebalance(tx, kpi.owner_user_id, periodStart, periodEnd, user.sub)
          : [];
      const weight = moved.find((m) => m.id === kpi.id)?.after ?? Number(kpi.weight);
      await this.audit(user.sub, 'KPI_CREATED', kpi.id, null, {
        name: kpi.name,
        owner_user_id: kpi.owner_user_id,
        department_id: kpi.department_id,
        status: kpi.status,
        weight,
      }, tx, { description: `KPI "${kpi.name}" created as ${kpi.status}` });
      return { ...kpi, weight: new Prisma.Decimal(weight) };
    });
    return created;
  }

  /**
   * Change a KPI's definition.
   *
   * Its creator may edit it, and so may an authority whose reach covers its
   * department. An authority's edit leaves the status alone. Anyone else's edit
   * to a published KPI sends it back to PENDING_APPROVAL, because the target
   * that was approved is no longer the target. A target or weight change on a
   * published KPI writes a `kpi_revisions` row in the same transaction, so the
   * value it replaced survives.
   *
   * Throws `ForbiddenException` for anyone else, and `BadRequestException` for a
   * DELETED KPI, a period that ends before it starts, a definition that no
   * longer fits its mode, or a weight that no longer fits the owner's
   * allocation.
   */
  async update(id: string, dto: UpdateKpiDto, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    await this.assertCanManage(kpi, user);
    if (kpi.status === 'DELETED') {
      throw new BadRequestException('A deleted KPI cannot be edited');
    }

    const target = dto.target_value ?? num(kpi.target_value);
    const direction = dto.direction ?? kpi.direction;
    const unit = dto.unit_label ?? kpi.unit_label;
    this.assertModeShape(kpi.mode, kpi.scoring_method, {
      ...(target !== null && { target_value: target }),
      ...(direction !== null && { direction }),
      ...(unit !== null && { unit_label: unit }),
    });

    const periodStart = dto.period_start ? toDateOnly(dto.period_start) : kpi.period_start;
    const periodEnd = dto.period_end ? toDateOnly(dto.period_end) : kpi.period_end;
    if (periodEnd < periodStart) {
      throw new BadRequestException('The period ends before it starts');
    }
    if (kpi.scope === 'INDIVIDUAL' && dto.weight !== undefined) {
      throw new BadRequestException(
        'The weight of an individual KPI is edited by management, not on the KPI',
      );
    }
    const weight = dto.weight ?? Number(kpi.weight);
    if (dto.name !== undefined || dto.period_start || dto.period_end) {
      await this.assertNoDuplicate(kpi, dto.name ?? kpi.name, periodStart, periodEnd, kpi.id);
    }

    const status =
      kpi.status === 'PUBLISHED' && !isAuthority(user.role) ? 'PENDING_APPROVAL' : kpi.status;
    const targetMoved =
      dto.target_value !== undefined && dto.target_value !== num(kpi.target_value);
    const weightMoved = dto.weight !== undefined && dto.weight !== Number(kpi.weight);
    const now = new Date();

    const data: Prisma.kpisUpdateInput = {
      ...(dto.name !== undefined && { name: dto.name }),
      ...(dto.description !== undefined && { description: dto.description }),
      ...(dto.unit_label !== undefined && { unit_label: dto.unit_label }),
      ...(dto.unit_symbol !== undefined && { unit_symbol: dto.unit_symbol }),
      ...(dto.target_value !== undefined && { target_value: dto.target_value }),
      ...(dto.baseline_value !== undefined && { baseline_value: dto.baseline_value }),
      ...(dto.direction !== undefined && { direction: dto.direction }),
      ...(dto.scoring_config !== undefined && {
        scoring_config: dto.scoring_config as Prisma.InputJsonValue,
      }),
      ...(dto.weight !== undefined && { weight: dto.weight }),
      ...(dto.period !== undefined && { period: dto.period }),
      period_start: periodStart,
      period_end: periodEnd,
      ...(dto.evidence_required !== undefined && {
        evidence_required: dto.evidence_required,
      }),
      ...(dto.review_required !== undefined && {
        review_required: dto.review_required,
      }),
      status,
      updated_at: now,
    };

    const changed = this.diff(kpi, dto);
    const saved = await this.prisma.$transaction(async (tx) => {
      if (kpi.status === 'PUBLISHED' && (targetMoved || weightMoved)) {
        await tx.kpi_revisions.create({
          data: {
            kpi_id: kpi.id,
            old_target: kpi.target_value,
            new_target: dto.target_value ?? kpi.target_value,
            old_weight: kpi.weight,
            new_weight: weight,
            effective_from: toDateOnly(now.toISOString()),
            reason: 'Edited on the KPI',
            changed_by_id: user.sub,
          },
        });
      }
      const row = await tx.kpis.update({ where: { id }, data });
      if (changed) await this.audit(user.sub, 'KPI_UPDATED', id, changed.before, changed.after, tx);
      // A moved period changes which KPIs overlap, for the old window and the new.
      if (kpi.scope === 'INDIVIDUAL' && kpi.owner_user_id && ALLOCATING_STATUSES.includes(status)) {
        await this.rebalance(tx, kpi.owner_user_id, periodStart, periodEnd, user.sub);
        if (periodStart.getTime() !== kpi.period_start.getTime() || periodEnd.getTime() !== kpi.period_end.getTime()) {
          await this.rebalance(tx, kpi.owner_user_id, kpi.period_start, kpi.period_end, user.sub);
        }
      }
      return row;
    });
    return saved;
  }

  /**
   * Save a manager's weight distribution for one employee's active KPIs.
   *
   * For an HOD, EA, or MD whose reach covers the employee's department (the
   * Digital Marketing exclusion applies to MD and EA as everywhere else).
   * Nobody sets their own. The whole set is replaced in one transaction under
   * the owner's row lock, and the set is marked customized so the system stops
   * re-splitting it. One audit row per KPI that moved records old and new.
   *
   * Throws `ForbiddenException` outside that authority, `NotFoundException`
   * for an unknown employee, and `BadRequestException` for a set that is not
   * exactly the employee's active KPIs or does not total 100.
   */
  async setWeights(ownerId: string, dto: SetKpiWeightsDto, user: JwtPayload) {
    if (!WEIGHT_MANAGER_ROLES.includes(user.role)) {
      throw new ForbiddenException('Only an HOD, the EA, or the MD can edit KPI weights');
    }
    if (ownerId === user.sub) {
      throw new ForbiddenException('Your own KPI weights are set by your manager');
    }
    const owner = await this.prisma.users.findFirst({
      where: { id: ownerId, deleted_at: null, is_active: true },
      select: { id: true, department_id: true, departments: { select: { name: true } } },
    });
    if (!owner) throw new NotFoundException('Employee not found');
    if (
      isRestrictedFromDigitalMarketing(user.role) &&
      isDigitalMarketingDepartment(owner.departments?.name)
    ) {
      throw new ForbiddenException('Outside your department scope');
    }
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    if (!canActOnDepartment(user.role, scope, owner.department_id)) {
      throw new ForbiddenException('That is outside your department');
    }

    const start = toDateOnly(dto.period_start);
    const end = toDateOnly(dto.period_end);
    if (end < start) throw new BadRequestException('The period ends before it starts');

    await this.prisma.$transaction(async (tx) => {
      const changes = await saveDistribution(tx, ownerId, start, end, dto.weights);
      for (const c of changes) {
        await this.audit(user.sub, 'KPI_WEIGHT_SET', c.id, { weight: c.before }, {
          weight: c.after,
          owner_user_id: ownerId,
          department_id: owner.department_id,
        }, tx, { description: `Weight of "${c.name}" set by management` });
      }
    });
    return this.allocationFor(ownerId, { period_start: dto.period_start, period_end: dto.period_end }, user);
  }

  /**
   * Hand a KPI to a different owner.
   *
   * INDIVIDUAL KPIs only: a shared KPI is re-allocated through contributions.
   * The new owner has to be inside the caller's reach and have room for the
   * weight in that period, and the KPI follows them to their department so
   * owner and department cannot drift apart. The audit log keeps the old and
   * new owner, which is the ownership history.
   *
   * Throws `ForbiddenException` outside the caller's authority,
   * `NotFoundException` for an unknown user, `BadRequestException` for a KPI
   * that is not individual, deleted, or already theirs.
   */
  async reassignOwner(id: string, newOwnerId: string, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    if (!isAuthority(user.role)) {
      throw new ForbiddenException('Only an authority can reassign a KPI');
    }
    await this.assertCanManage(kpi, user);
    if (kpi.scope !== 'INDIVIDUAL') {
      throw new BadRequestException('Only an individual KPI has an owner to reassign');
    }
    if (kpi.status === 'DELETED') throw new BadRequestException('A deleted KPI cannot be reassigned');
    if (kpi.owner_user_id === newOwnerId) throw new BadRequestException('That person already owns this KPI');

    const owner = await this.prisma.users.findFirst({
      where: { id: newOwnerId, deleted_at: null, is_active: true },
      select: { id: true, department_id: true },
    });
    if (!owner) throw new NotFoundException('Owner not found');
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    if (!canActOnDepartment(user.role, scope, owner.department_id)) {
      throw new ForbiddenException('That is outside your department');
    }

    return this.prisma.$transaction(async (tx) => {
      // Weight belonged to the old owner's set, so it starts again at 0 in the new one.
      const saved = await tx.kpis.update({
        where: { id },
        data: {
          owner_user_id: newOwnerId,
          department_id: owner.department_id,
          weight: 0,
          weight_customized: false,
          updated_at: new Date(),
        },
      });
      if (ALLOCATING_STATUSES.includes(kpi.status)) {
        for (const ownerId of [newOwnerId, kpi.owner_user_id]) {
          if (ownerId) await this.rebalance(tx, ownerId, kpi.period_start, kpi.period_end, user.sub);
        }
      }
      await this.audit(
        user.sub,
        'KPI_OWNER_CHANGED',
        id,
        { owner_user_id: kpi.owner_user_id, department_id: kpi.department_id },
        { owner_user_id: newOwnerId, department_id: owner.department_id },
        tx,
      );
      return saved;
    });
  }

  /**
   * Submit a draft, send a pending KPI back, quick approve one, or delete.
   *
   * `kpi-lifecycle.ts` says which moves exist; who may make each depends on
   * whose KPI it is, so that is decided here:
   *
   * - Submitting a draft is for its creator, and goes where their role sends
   *   it: PUBLISHED for an authority, PENDING_APPROVAL for anyone else.
   * - Approving is for an authority whose reach covers the KPI's department,
   *   and never the KPI's own owner.
   * - Sending back is for that same authority, or the creator withdrawing it.
   * - Deleting is for that authority at any point, or the creator before the
   *   KPI is published. An employee cannot delete a published KPI to drop a
   *   bad result.
   *
   * Throws `BadRequestException` for a move that does not exist, a submission
   * to the wrong status, a deletion without a reason, a weight that no longer
   * fits, or a KPI that moved on concurrently. Throws `ForbiddenException` for a
   * caller who may not make the move.
   */
  async changeStatus(id: string, dto: ChangeKpiStatusDto, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    await this.assertCanRead(kpi, user);

    const from = kpi.status;
    const to = dto.status;
    if (!isLegalMove(from, to)) {
      throw new BadRequestException(`A KPI cannot go from ${from} to ${to}`);
    }
    if (to === 'DELETED' && !dto.reason) {
      throw new BadRequestException('A deletion needs a reason');
    }

    const isCreator = kpi.created_by_id === user.sub;
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    const reaches = canActOnDepartment(user.role, scope, kpi.department_id);

    let allowed: boolean;
    if (from === 'DRAFT' && to !== 'DELETED') {
      allowed = isCreator;
      const expected = submittedStatus(user.role);
      if (allowed && to !== expected) {
        throw new BadRequestException(`Your KPI goes to ${expected} when submitted`);
      }
    } else if (from === 'PENDING_APPROVAL' && to === 'PUBLISHED') {
      allowed = reaches && kpi.owner_user_id !== user.sub;
    } else if (to === 'DELETED') {
      allowed = reaches || (isCreator && from !== 'PUBLISHED');
    } else {
      allowed = reaches || isCreator;
    }
    if (!allowed) {
      throw new ForbiddenException(`You cannot move this KPI to ${to}`);
    }

    const now = new Date();
    const data: Prisma.kpisUpdateInput = {
      status: to,
      ...(from === 'PENDING_APPROVAL' &&
        to === 'PUBLISHED' && { approved_by_id: user.sub, approved_at: now }),
      // A KPI sent back has no share to hold, and must not bring a stale one into a customized set.
      ...(to === 'DRAFT' && kpi.scope === 'INDIVIDUAL' && { weight: 0, weight_customized: false }),
      ...(to === 'DELETED' && {
        cancelled_at: now,
        cancel_reason: dto.reason ?? null,
      }),
      updated_at: now,
    };

    // The current status is in the where clause rather than an if above it, so
    // two approvals racing produce one approval and one 400.
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.kpis.updateMany({ where: { id, status: from }, data });
      if (count === 0) {
        throw new BadRequestException('The KPI moved on while you were looking at it');
      }
      if (
        kpi.scope === 'INDIVIDUAL' &&
        kpi.owner_user_id &&
        ALLOCATING_STATUSES.includes(from) !== ALLOCATING_STATUSES.includes(to)
      ) {
        await this.rebalance(tx, kpi.owner_user_id, kpi.period_start, kpi.period_end, user.sub);
      }
      await this.audit(user.sub, 'KPI_STATUS_CHANGED', id, { status: from }, { status: to }, tx, {
        reason: dto.reason ?? null,
        description:
          from === 'PENDING_APPROVAL' && to === 'PUBLISHED'
            ? 'Approved'
            : from === 'PENDING_APPROVAL' && to === 'DRAFT'
              ? 'Returned for correction'
              : to === 'DELETED'
                ? 'Deleted'
                : `Moved from ${from} to ${to}`,
      });
    });
    return this.loadKpi(id);
  }

  /**
   * Quick approve: PENDING_APPROVAL to PUBLISHED in one call, with the same
   * rules as the status route.
   *
   * Throws `BadRequestException` when the KPI is not pending, and whatever
   * `changeStatus` throws otherwise.
   */
  async approve(id: string, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    if (kpi.status !== 'PENDING_APPROVAL') {
      throw new BadRequestException('Only a KPI pending approval can be approved');
    }
    return this.changeStatus(id, { status: 'PUBLISHED' }, user);
  }

  // ------------------------------------------------------------- progress

  /**
   * Record what actually happened. The server derives the percentage; nobody
   * sends one.
   *
   * The owner enters the actual, and only a reviewer enters a rating, which is
   * the one case where the person being measured is not the person typing.
   *
   * Throws `ForbiddenException` when the caller neither owns nor contributes to
   * the KPI, or when an owner tries to rate themselves. Throws
   * `BadRequestException` when the KPI is not in a status that accepts the
   * entry, when the field sent does not match the mode, or when evidence was
   * required and none came.
   */
  async recordUpdate(id: string, dto: RecordKpiUpdateDto, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    const isRating = kpi.mode === 'RATING';

    if (isRating) {
      if (!(await this.canReview(kpi, user))) {
        throw new ForbiddenException('Only a reviewer can rate this KPI');
      }
      if (!acceptsProgress(kpi.status)) {
        throw new BadRequestException(`A ${kpi.status} KPI cannot be rated`);
      }
      if (dto.rating === undefined) {
        throw new BadRequestException('A rating KPI needs a rating');
      }
      const config = this.configOf(kpi);
      const maxRating = config.max_rating ?? 5;
      if (dto.rating > maxRating) {
        throw new BadRequestException(`The scale for this KPI ends at ${maxRating}`);
      }
    } else {
      if (!(await this.canRecord(kpi, user))) {
        throw new ForbiddenException('This KPI is not yours to update');
      }
      if (!acceptsProgress(kpi.status)) {
        throw new BadRequestException(
          `A ${kpi.status} KPI does not accept updates`,
        );
      }
      if (dto.rating !== undefined) {
        throw new BadRequestException('Only a rating KPI takes a rating');
      }
      if (kpi.mode === 'QUANTITATIVE' && dto.actual_value === undefined) {
        throw new BadRequestException('Enter the actual figure');
      }
      if (kpi.mode === 'BINARY' && dto.binary_done === undefined) {
        throw new BadRequestException('Tick completed or not completed');
      }
      if (kpi.mode === 'MILESTONE') {
        throw new BadRequestException(
          'Milestone progress is a tick on a stage, not an update',
        );
      }
    }

    if (kpi.evidence_required && !dto.evidence_url) {
      throw new BadRequestException('This KPI was created requiring evidence');
    }

    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.kpi_updates.findFirst({
        where: { kpi_id: kpi.id },
        orderBy: { created_at: 'desc' },
      });
      const row = await tx.kpi_updates.create({
        data: {
          kpi_id: kpi.id,
          actual_value: dto.actual_value ?? null,
          binary_done: dto.binary_done ?? null,
          rating: dto.rating ?? null,
          remarks: dto.remarks ?? null,
          evidence_url: dto.evidence_url ?? null,
          entered_by_id: user.sub,
        },
      });
      const shown = (u: typeof row | null) =>
        u && { actual_value: u.actual_value === null ? null : Number(u.actual_value), binary_done: u.binary_done, rating: u.rating };
      await this.audit(user.sub, 'KPI_VALUE_RECORDED', kpi.id, shown(previous), shown(row), tx, {
        reason: dto.remarks ?? null,
        description: 'Value entered by hand',
      });
      return row;
    });
  }

  /**
   * Tick or untick one stage of a milestone KPI.
   *
   * Ticking is a toggle rather than a one-way door, because a stage marked
   * complete by mistake is common and the alternative is cancelling the KPI.
   *
   * Throws `NotFoundException` when the stage is not on this KPI and
   * `BadRequestException` when the KPI is not accepting progress.
   */
  async tickMilestone(id: string, milestoneId: string, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    if (kpi.mode !== 'MILESTONE') {
      throw new BadRequestException('This KPI has no milestones');
    }
    if (!(await this.canRecord(kpi, user))) {
      throw new ForbiddenException('This KPI is not yours to update');
    }
    if (!acceptsProgress(kpi.status)) {
      throw new BadRequestException(`A ${kpi.status} KPI does not accept updates`);
    }

    const milestone = await this.prisma.kpi_milestones.findFirst({
      where: { id: milestoneId, kpi_id: kpi.id },
    });
    if (!milestone) throw new NotFoundException('Milestone not found');

    const completing = milestone.completed_at === null;
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.kpi_milestones.update({
        where: { id: milestone.id },
        data: {
          completed_at: completing ? new Date() : null,
          completed_by_id: completing ? user.sub : null,
        },
      });
      await this.audit(
        user.sub,
        'KPI_MILESTONE_TICKED',
        kpi.id,
        { completed: !completing },
        { milestone: milestone.title, completed: completing },
        tx,
      );
      return row;
    });
  }

  /**
   * Replace the contribution allocation of a shared KPI.
   *
   * The whole set is sent and the whole set is replaced, so a member dropped
   * from the list loses their share instead of keeping a stale one.
   *
   * Throws `BadRequestException` on an INDIVIDUAL KPI, which is owned outright
   * and has nothing to allocate, or when the shares total more than 100.
   */
  async setContributions(
    id: string,
    dto: SetKpiContributionsDto,
    user: JwtPayload,
  ) {
    const kpi = await this.loadKpi(id);
    await this.assertCanManage(kpi, user);
    if (kpi.scope === 'INDIVIDUAL') {
      throw new BadRequestException(
        'An individual KPI is owned outright and has no shares to allocate',
      );
    }
    this.assertShares(dto.contributions);

    return this.prisma.$transaction(async (tx) => {
      const before = await tx.kpi_contributions.findMany({ where: { kpi_id: kpi.id } });
      await tx.kpi_contributions.deleteMany({ where: { kpi_id: kpi.id } });
      await this.audit(
        user.sub,
        'KPI_ALLOCATION_CHANGED',
        kpi.id,
        { contributions: before.map((c) => ({ user_id: c.user_id, share: Number(c.share) })) },
        { contributions: dto.contributions },
        tx,
      );
      if (dto.contributions.length === 0) return [];
      await tx.kpi_contributions.createMany({
        data: dto.contributions.map((entry) => ({
          kpi_id: kpi.id,
          user_id: entry.user_id,
          share: entry.share,
        })),
      });
      return tx.kpi_contributions.findMany({ where: { kpi_id: kpi.id } });
    });
  }

  /**
   * Change an approved target or weight, keeping the original.
   *
   * The new values go onto the KPI and the old ones onto a revision row, so
   * both stay visible and the change is attributable to a person, a date, and a
   * reason. This is the only way an approved target moves.
   *
   * Throws `BadRequestException` when neither a target nor a weight is sent,
   * when the KPI is deleted, or when a weight is sent for an individual KPI,
   * whose weight is edited through `setWeights`.
   */
  async createRevision(
    id: string,
    dto: CreateKpiRevisionDto,
    user: JwtPayload,
  ) {
    const kpi = await this.loadKpi(id);
    await this.assertCanManage(kpi, user);
    if (kpi.status === 'DELETED') {
      throw new BadRequestException('A deleted KPI cannot be revised');
    }
    if (dto.new_target === undefined && dto.new_weight === undefined) {
      throw new BadRequestException('A revision has to change the target or the weight');
    }
    if (dto.new_target !== undefined && kpi.mode !== 'QUANTITATIVE') {
      throw new BadRequestException('Only a quantitative KPI has a target to revise');
    }
    if (dto.new_weight !== undefined && kpi.scope === 'INDIVIDUAL') {
      throw new BadRequestException(
        'The weight of an individual KPI is edited by management, not through a revision',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const revision = await tx.kpi_revisions.create({
        data: {
          kpi_id: kpi.id,
          old_target: kpi.target_value,
          new_target: dto.new_target ?? kpi.target_value,
          old_weight: kpi.weight,
          new_weight: dto.new_weight ?? kpi.weight,
          effective_from: toDateOnly(dto.effective_from),
          reason: dto.reason,
          changed_by_id: user.sub,
        },
      });
      await this.audit(
        user.sub,
        'KPI_REVISED',
        kpi.id,
        { target: kpi.target_value === null ? null : Number(kpi.target_value), weight: Number(kpi.weight) },
        { target: dto.new_target ?? null, weight: dto.new_weight ?? null, effective_from: dto.effective_from, revision: revision.id },
        tx,
        { reason: dto.reason },
      );
      await tx.kpis.update({
        where: { id: kpi.id },
        data: {
          ...(dto.new_target !== undefined && { target_value: dto.new_target }),
          ...(dto.new_weight !== undefined && { weight: dto.new_weight }),
          updated_at: new Date(),
        },
      });
      return revision;
    });
  }

  // ---------------------------------------------------------------- reads

  /** The unit library, filtered. On the service so the controller stays a list
   * of routes. */
  searchUnits(query: string | undefined) {
    return searchUnits(query ?? '');
  }

  /**
   * One page of the KPIs the caller may see, newest period first.
   *
   * Department scope decides the widest set: the MD office sees everything, a
   * HOD or Department Controller their departments, and an employee the KPIs
   * that are theirs or their department's. `view=own` narrows that to KPIs the
   * caller owns and `view=others` to everyone else's. Every filter is ANDed onto
   * the visible set, so a query parameter can narrow it and never widen it, and
   * `total` counts the same set. DELETED KPIs only come back when asked for by
   * status.
   */
  async list(filter: KpiFilterDto, user: JwtPayload) {
    const and: Prisma.kpisWhereInput[] = [await this.visibilityFilter(user)];

    if (filter.view === 'own') and.push({ owner_user_id: user.sub });
    if (filter.view === 'others') {
      and.push({ OR: [{ owner_user_id: null }, { owner_user_id: { not: user.sub } }] });
    }
    and.push({ status: filter.status ?? { not: 'DELETED' } });
    if (filter.scope) and.push({ scope: filter.scope });
    if (filter.mode) and.push({ mode: filter.mode });
    if (filter.owner_user_id) and.push({ owner_user_id: filter.owner_user_id });
    if (filter.department_id) and.push({ department_id: filter.department_id });
    if (filter.project_id) and.push({ project_id: filter.project_id });
    const q = filter.q?.trim();
    if (q) {
      and.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
        ],
      });
    }
    if (filter.from && filter.to) {
      const from = new Date(`${filter.from.slice(0, 10)}T00:00:00.000Z`);
      const to = new Date(`${filter.to.slice(0, 10)}T00:00:00.000Z`);
      if (to < from) throw new BadRequestException('The range ends before it starts');
      and.push({ period_start: { lte: to }, period_end: { gte: from } });
    } else if (filter.fy) {
      and.push({
        period_start: { lte: new Date(Date.UTC(filter.fy + 1, 2, 31)) },
        period_end: { gte: new Date(Date.UTC(filter.fy, 3, 1)) },
      });
    }
    if (filter.month && filter.year) {
      const { start, end } = monthWindow(filter.year, filter.month);
      and.push({ period_start: { lte: end }, period_end: { gte: start } });
    }

    const where: Prisma.kpisWhereInput = { AND: and };
    const page = filter.page ?? 1;
    const limit = filter.limit ?? 20;
    const dir = filter.order ?? (filter.sort === 'name' ? 'asc' : 'desc');
    const orderBy: Prisma.kpisOrderByWithRelationInput[] = [
      filter.sort === 'name'
        ? { name: dir }
        : filter.sort === 'weight'
          ? { weight: dir }
          : filter.sort === 'updated'
            ? { updated_at: dir }
            : { period_start: dir },
      { created_at: 'desc' },
    ];
    const [rows, total] = await Promise.all([
      this.prisma.kpis.findMany({ where, orderBy, skip: (page - 1) * limit, take: limit }),
      this.prisma.kpis.count({ where }),
    ]);
    const measured = await this.measureMany(rows);
    const department_names = new Map(
      (
        await this.prisma.departments.findMany({
          where: { id: { in: [...new Set(rows.map((r) => r.department_id).filter((id): id is string => !!id))] } },
          select: { id: true, name: true },
        })
      ).map((d) => [d.id, d.name]),
    );
    const items = await attachUsers(this.prisma, rows, ['owner_user_id', 'created_by_id']);
    return {
      items: items.map((item) => ({
        ...item,
        department_name: item.department_id ? (department_names.get(item.department_id) ?? null) : null,
        measured: measured.get(item.id) ?? null,
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * How much of one person's KPI weight is taken in a period, and how much is
   * left for an authority to assign. Only PENDING_APPROVAL and PUBLISHED
   * INDIVIDUAL KPIs overlapping the period count, so the employee's own KPIs
   * are counted before anything an authority adds.
   *
   * Anyone may read their own. Reading somebody else's takes an authority whose
   * reach covers that person's department. Throws `NotFoundException` for an
   * unknown user and `ForbiddenException` otherwise.
   */
  async allocationFor(userId: string, query: AllocationQueryDto, user: JwtPayload) {
    if (userId !== user.sub) {
      const subject = await this.prisma.users.findFirst({
        where: { id: userId, deleted_at: null },
        select: { department_id: true },
      });
      if (!subject) throw new NotFoundException('User not found');
      const scope = await this.departmentScope.resolveDepartmentScope(user);
      if (!canActOnDepartment(user.role, scope, subject.department_id)) {
        throw new ForbiddenException('Outside your department scope');
      }
    }

    const rows = await this.allocatingKpis(
      userId,
      toDateOnly(query.period_start),
      toDateOnly(query.period_end),
    );
    return {
      user_id: userId,
      permitted: PERMITTED_ALLOCATION,
      ...allocation(rows.map((row) => Number(row.weight))),
      ...describeSet(rows),
      kpis: rows.map(({ weight_customized: _c, ...row }) => ({ ...row, weight: Number(row.weight) })),
    };
  }

  /**
   * One KPI's chat, oldest first, with each author resolved. Readable by
   * whoever may read the KPI, the same rule as `findOne`.
   *
   * ponytail: the latest 200 messages and no cursor, as on the project thread.
   * Keyset pagination on `(kpi_id, created_at)` when a thread outgrows it.
   */
  async listMessages(id: string, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    await this.assertCanRead(kpi, user);
    const rows = await this.prisma.kpi_messages.findMany({
      where: { kpi_id: id },
      orderBy: { created_at: 'desc' },
      take: 200,
    });
    return attachUsers(this.prisma, rows.reverse(), ['user_id']);
  }

  /**
   * Post to one KPI's chat and notify its owner and creator, minus the sender.
   *
   * Throws `ForbiddenException` when the caller may not read the KPI and
   * `BadRequestException` when it is deleted, since a deleted KPI's thread is
   * history. Notification delivery is best effort and never rolls back the
   * message.
   */
  async createMessage(id: string, dto: CreateKpiMessageDto, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    await this.assertCanRead(kpi, user);
    if (kpi.status === 'DELETED') {
      throw new BadRequestException('A deleted KPI cannot take new messages');
    }

    const row = await this.prisma.kpi_messages.create({
      data: { kpi_id: id, user_id: user.sub, content: dto.content },
    });
    const message = (await attachUsers(this.prisma, [row], ['user_id']))[0] ?? row;

    const recipients = new Set([kpi.owner_user_id, kpi.created_by_id]);
    recipients.delete(user.sub);
    await this.notifications.notifyMany(
      [...recipients]
        .filter((recipient): recipient is string => recipient !== null)
        .map((recipientId) => ({
          recipientId,
          type: notification_type_enum.KPI_MESSAGE,
          title: 'New KPI message',
          message: `${user.fullName ?? user.username} wrote on "${kpi.name}"`,
          entityType: 'kpi' as const,
          entityId: id,
        })),
    );

    return message;
  }

  /**
   * One page of existing `performance_scores` rows for the View Score tab,
   * searched and filtered. Nothing here calculates a score.
   *
   * The caller's department scope is applied before any filter and every
   * filter is ANDed onto it, so a department or user outside the caller's reach
   * comes back empty rather than exposed, and `total` counts only what the
   * caller may see. `departments` is the list the department filter may offer.
   * No month or year means every period.
   */
  async scores(query: ScoreSearchDto, user: JwtPayload) {
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    const userAnd: Prisma.usersWhereInput[] = [];
    if (!scope.unrestricted) {
      userAnd.push({ department_id: { in: scope.departmentIds } });
    }
    if (isRestrictedFromDigitalMarketing(user.role)) {
      const dmDepts = await this.prisma.departments.findMany({
        where: { name: { contains: 'Digital Marketing', mode: 'insensitive' } },
        select: { id: true },
      });
      const dmIds = dmDepts.map((d) => d.id);
      if (dmIds.length > 0) {
        userAnd.push({
          OR: [
            { department_id: null },
            { department_id: { notIn: dmIds } },
          ],
        });
      }
    }
    if (query.department_id) userAnd.push({ department_id: query.department_id });
    if (query.user_id) userAnd.push({ id: query.user_id });
    if (query.role) userAnd.push({ role: query.role });
    const q = query.q?.trim();
    if (q) {
      userAnd.push({
        OR: [
          { full_name: { contains: q, mode: 'insensitive' } },
          { username: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.performance_scoresWhereInput = {
      users: { AND: userAnd },
      ...(query.month && { month: query.month }),
      ...(query.year && { year: query.year }),
    };
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const [rows, total, departments] = await Promise.all([
      this.prisma.performance_scores.findMany({
        where,
        orderBy: [{ year: 'desc' }, { month: 'desc' }, { final_score: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          users: {
            select: {
              id: true,
              full_name: true,
              username: true,
              email: true,
              role: true,
              departments: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.performance_scores.count({ where }),
      this.prisma.departments.findMany({
        where: {
          ...(scope.unrestricted ? {} : { id: { in: scope.departmentIds } }),
          ...(isRestrictedFromDigitalMarketing(user.role)
            ? { NOT: { name: { contains: 'Digital Marketing', mode: 'insensitive' } } }
            : {}),
        },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);

    return {
      items: rows.map((row) => {
        const { departments: department, ...person } = row.users;
        return {
          id: row.id,
          user: person,
          department,
          month: row.month,
          year: row.year,
          final_score: num(row.final_score),
          self_productivity_score: num(row.self_productivity_score),
          assigned_task_score: num(row.assigned_task_score),
          self_actions_completed: row.self_actions_completed,
          self_actions_total: row.self_actions_total,
          assigned_tasks_completed: row.assigned_tasks_completed,
          assigned_tasks_total: row.assigned_tasks_total,
          overdue_tasks_count: row.overdue_tasks_count,
          is_finalized: row.is_finalized ?? false,
        };
      }),
      total,
      page,
      limit,
      departments,
    };
  }

  /**
   * One KPI with everything hanging off it: stages, allocation, the history of
   * actuals, the revisions, and the achievement and score as they stand.
   *
   * Throws `NotFoundException` when it does not exist and `ForbiddenException`
   * when it is outside the caller's department scope.
   */
  async findOne(id: string, user: JwtPayload) {
    const kpi = await this.loadKpi(id);
    await this.assertCanRead(kpi, user);

    const [milestones, contributions, updates, revisions] = await Promise.all([
      this.prisma.kpi_milestones.findMany({
        where: { kpi_id: id },
        orderBy: { sequence: 'asc' },
      }),
      this.prisma.kpi_contributions.findMany({ where: { kpi_id: id } }),
      this.prisma.kpi_updates.findMany({
        where: { kpi_id: id },
        orderBy: { created_at: 'desc' },
        take: 50,
      }),
      this.prisma.kpi_revisions.findMany({
        where: { kpi_id: id },
        orderBy: { created_at: 'desc' },
      }),
    ]);

    const measured = this.measure(kpi, milestones, updates[0] ?? null);
    const log = await this.prisma.audit_logs.findMany({
      where: { entity: 'kpi', entity_id: id },
      orderBy: { created_at: 'desc' },
      take: 50,
    });
    const history = (await attachUsers(this.prisma, log, ['user_id'])).map((row) => ({
      id: row.id,
      action: row.action,
      at: row.created_at,
      by: row.user_id_user ?? null,
      before: row.old_value ? safeJson(row.old_value) : null,
      after: row.new_value ? safeJson(row.new_value) : null,
    }));

    return {
      ...kpi,
      history,
      gap: gapOf(kpi, measured.actual_value),
      data_source: 'MANUAL',
      ...(await attachUsers(this.prisma, [kpi], ['owner_user_id', 'created_by_id']))[0],
      milestones,
      contributions: await attachUsers(this.prisma, contributions, ['user_id']),
      updates: await attachUsers(this.prisma, updates, ['entered_by_id']),
      revisions: await attachUsers(this.prisma, revisions, ['changed_by_id']),
      ...measured,
    };
  }

  /**
   * The PS Score for one person over a month.
   *
   * Every KPI whose cycle covers the month is in scope, so a monthly and an
   * annual KPI can be carried at the same time. Deleted KPIs come back in the
   * list marked excluded rather than being hidden, because an employee asking
   * why their score moved deserves to see the KPI that was dropped.
   *
   * Throws `ForbiddenException` when the caller may not read the subject's
   * department. Anyone may read their own.
   */
  async psScoreFor(userId: string, query: PsScoreQueryDto, user: JwtPayload) {
    if (userId !== user.sub) {
      const subject = await this.prisma.users.findFirst({
        where: { id: userId, deleted_at: null },
        select: { id: true, department_id: true, departments: { select: { name: true } } },
      });
      if (!subject) throw new NotFoundException('User not found');
      if (
        isRestrictedFromDigitalMarketing(user.role) &&
        isDigitalMarketingDepartment(subject.departments?.name)
      ) {
        throw new ForbiddenException('Outside your department scope');
      }
      const scope = await this.departmentScope.resolveDepartmentScope(user);
      const visible =
        scope.unrestricted ||
        (subject.department_id !== null &&
          scope.departmentIds.includes(subject.department_id));
      if (!visible) throw new ForbiddenException('Outside your department scope');
    }

    const now = new Date();
    const year = query.year ?? now.getUTCFullYear();
    const month = query.month ?? now.getUTCMonth() + 1;
    const { start, end } = monthWindow(year, month);

    const shares = await this.prisma.kpi_contributions.findMany({
      where: { user_id: userId },
    });
    const shareByKpi = new Map(shares.map((row) => [row.kpi_id, Number(row.share)]));

    const kpis = await this.prisma.kpis.findMany({
      where: {
        // DELETED stays in so the breakdown can show it as excluded.
        status: { in: ['PUBLISHED', 'DELETED'] },
        period_start: { lte: end },
        period_end: { gte: start },
        OR: [
          { scope: 'INDIVIDUAL', owner_user_id: userId },
          { id: { in: [...shareByKpi.keys()] } },
        ],
      },
      orderBy: { created_at: 'asc' },
    });

    const ids = kpis.map((kpi) => kpi.id);
    const [milestones, updates] = await Promise.all([
      this.prisma.kpi_milestones.findMany({ where: { kpi_id: { in: ids } } }),
      // ponytail: the whole update history for this set, newest first, and the
      // first row per KPI wins. A person carries a handful of KPIs and each
      // carries a handful of updates. Ceiling: a KPI updated daily for a year.
      // Upgrade path is DISTINCT ON (kpi_id) in raw SQL.
      this.prisma.kpi_updates.findMany({
        where: { kpi_id: { in: ids } },
        orderBy: { created_at: 'desc' },
      }),
    ]);

    const latest = new Map<string, (typeof updates)[number]>();
    for (const update of updates) {
      if (!latest.has(update.kpi_id)) latest.set(update.kpi_id, update);
    }
    const stagesOf = (kpiId: string) =>
      milestones.filter((row) => row.kpi_id === kpiId);

    const lines = kpis.map((kpi) => {
      const measured = this.measure(kpi, stagesOf(kpi.id), latest.get(kpi.id) ?? null);
      const input: PsScoreInput = {
        kpi_id: kpi.id,
        weight: Number(kpi.weight),
        score: measured.score,
        contribution_share:
          kpi.scope === 'INDIVIDUAL' ? 100 : (shareByKpi.get(kpi.id) ?? 100),
        excluded: !isCountable(kpi.status),
      };
      return { kpi, measured, input };
    });

    const result = psScore(lines.map((line) => line.input));

    return {
      user_id: userId,
      month,
      year,
      ps_score: result.ps_score,
      counted_weight: result.counted_weight,
      declared_weight: result.declared_weight,
      kpis: lines.map((line, index) => {
        const computed = result.lines[index];
        return {
          id: line.kpi.id,
          name: line.kpi.name,
          scope: line.kpi.scope,
          mode: line.kpi.mode,
          status: line.kpi.status,
          unit_label: line.kpi.unit_label,
          unit_symbol: line.kpi.unit_symbol,
          target_value: num(line.kpi.target_value),
          weight: Number(line.kpi.weight),
          ...line.measured,
          effective_weight: computed?.effective_weight ?? 0,
          contribution_share: computed?.contribution_share ?? 100,
          contribution: computed?.contribution ?? null,
          counted: computed?.counted ?? false,
        };
      }),
    };
  }

  /**
   * Achievement for each KPI as it stands, in one pass over the page: one query
   * for milestones and one for updates, whatever the number of KPIs. Uses the
   * same `measure` as the KPI screens. `last_update_at` is when somebody last
   * entered a value, and `data_source` says the figure was typed in, because no
   * KPI is fed from another system.
   */
  private async measureMany(
    kpis: Array<Parameters<KpiService['measure']>[0] & { id: string; mode: kpi_mode_enum }>,
  ) {
    const ids = kpis.map((kpi) => kpi.id);
    if (ids.length === 0) return new Map<string, KpiMeasured>();
    const [milestones, updates] = await Promise.all([
      this.prisma.kpi_milestones.findMany({ where: { kpi_id: { in: ids } } }),
      this.prisma.kpi_updates.findMany({
        where: { kpi_id: { in: ids } },
        orderBy: { created_at: 'desc' },
      }),
    ]);
    const latest = new Map<string, (typeof updates)[number]>();
    for (const update of updates) if (!latest.has(update.kpi_id)) latest.set(update.kpi_id, update);
    const stages = new Map<string, typeof milestones>();
    for (const row of milestones) stages.set(row.kpi_id, [...(stages.get(row.kpi_id) ?? []), row]);

    return new Map<string, KpiMeasured>(
      kpis.map((kpi) => {
        const update = latest.get(kpi.id) ?? null;
        const measured = this.measure(kpi, stages.get(kpi.id) ?? [], update);
        return [
          kpi.id,
          {
            ...measured,
            gap: gapOf(kpi, measured.actual_value),
            last_update_at: update?.created_at ?? null,
            data_source: 'MANUAL' as const,
          },
        ];
      }),
    );
  }

  /**
   * Register analytics for the KPIs the caller can see: how many are meeting
   * target, how departments and owners compare, what needs attention, and how
   * the average achievement moved month by month.
   *
   * Only PUBLISHED KPIs count; a draft or pending KPI is not yet a commitment.
   * A KPI with nothing entered is "not measured", never a failure and never in
   * an average. The trend replays each month with the latest value entered by
   * that month's end, using the same `measure`, so it comes from recorded
   * updates and months before the first update are left empty.
   *
   * Throws `ForbiddenException` when the requested department is outside the
   * caller's scope.
   *
   * ponytail: up to 2000 KPIs and their updates are read for one request.
   */
  async analytics(query: KpiAnalyticsQueryDto, user: JwtPayload) {
    const now = new Date();
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    if (query.department_id && !scope.unrestricted && !scope.departmentIds.includes(query.department_id)) {
      throw new ForbiddenException('Outside your department scope');
    }

    const currentFy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    const fy = query.fy ?? currentFy;
    let start = new Date(Date.UTC(fy, 3, 1));
    let end = new Date(Date.UTC(fy + 1, 2, 31));
    if (query.month) {
      const year = query.month >= 4 ? fy : fy + 1;
      ({ start, end } = monthWindow(year, query.month));
    }
    if (query.from && query.to) {
      start = new Date(`${query.from.slice(0, 10)}T00:00:00.000Z`);
      end = new Date(`${query.to.slice(0, 10)}T00:00:00.000Z`);
      if (end < start) throw new BadRequestException('The range ends before it starts');
    }

    const kpis = await this.prisma.kpis.findMany({
      where: {
        AND: [
          await this.visibilityFilter(user),
          { status: 'PUBLISHED', period_start: { lte: end }, period_end: { gte: start } },
          query.department_id ? { department_id: query.department_id } : {},
          query.owner_user_id ? { owner_user_id: query.owner_user_id } : {},
          query.mode ? { mode: query.mode } : {},
        ],
      },
      orderBy: { created_at: 'asc' },
      take: 2000,
    });

    const ids = kpis.map((kpi) => kpi.id);
    const [milestones, updates, departments, remarks, firstPeriod] = await Promise.all([
      this.prisma.kpi_milestones.findMany({ where: { kpi_id: { in: ids } } }),
      this.prisma.kpi_updates.findMany({ where: { kpi_id: { in: ids } }, orderBy: { created_at: 'desc' } }),
      this.prisma.departments.findMany({ select: { id: true, name: true } }),
      this.prisma.kpi_updates.findMany({
        where: { kpi_id: { in: ids }, remarks: { not: null } },
        orderBy: { created_at: 'desc' },
        take: 8,
        select: { id: true, kpi_id: true, remarks: true, created_at: true, entered_by_id: true },
      }),
      this.prisma.kpis.aggregate({ _min: { period_start: true } }),
    ]);

    const stagesOf = new Map<string, typeof milestones>();
    for (const row of milestones) stagesOf.set(row.kpi_id, [...(stagesOf.get(row.kpi_id) ?? []), row]);
    const updatesOf = new Map<string, typeof updates>();
    for (const row of updates) updatesOf.set(row.kpi_id, [...(updatesOf.get(row.kpi_id) ?? []), row]);

    const asOf = (kpi: (typeof kpis)[number], at: Date | null) => {
      const history = updatesOf.get(kpi.id) ?? [];
      const update = (at ? history.find((u) => u.created_at <= at) : history[0]) ?? null;
      const stages = (stagesOf.get(kpi.id) ?? []).map((m) =>
        at && m.completed_at && m.completed_at > at ? { ...m, completed_at: null } : m,
      );
      return this.measure(kpi, stages, update);
    };

    const nameOfDept = new Map(departments.map((d) => [d.id, d.name]));
    const rows = kpis.map((kpi) => {
      const measured = asOf(kpi, null);
      return { kpi, achievement: measured.achievement, actual: measured.actual_value, gap: gapOf(kpi, measured.actual_value) };
    });
    const measuredRows = rows.filter((r) => r.achievement !== null);
    const mean = (values: number[]) =>
      values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null;
    const summary = (set: typeof rows) => {
      const got = set.filter((r) => r.achievement !== null);
      return {
        count: set.length,
        measured: got.length,
        meeting: got.filter((r) => (r.achievement as number) >= 100).length,
        below: got.filter((r) => (r.achievement as number) < 100).length,
        averageAchievement: mean(got.map((r) => r.achievement as number)),
      };
    };

    const byDepartment = [...new Set(rows.map((r) => r.kpi.department_id))].map((id) => ({
      id,
      name: id ? (nameOfDept.get(id) ?? 'Unknown') : 'No department',
      ...summary(rows.filter((r) => r.kpi.department_id === id)),
    }));

    const ownerIds = [...new Set(rows.map((r) => r.kpi.owner_user_id).filter((id): id is string => !!id))];
    const people = await this.prisma.users.findMany({
      where: { id: { in: ownerIds } },
      select: { id: true, full_name: true },
    });
    const nameOfUser = new Map(people.map((u) => [u.id, u.full_name]));
    const byOwner = ownerIds
      .map((id) => ({ id, name: nameOfUser.get(id) ?? 'Unknown', ...summary(rows.filter((r) => r.kpi.owner_user_id === id)) }))
      .sort((a, b) => b.below - a.below || (a.averageAchievement ?? 101) - (b.averageAchievement ?? 101))
      .slice(0, 15);

    const describe = (r: (typeof rows)[number]) => ({
      id: r.kpi.id,
      name: r.kpi.name,
      department: r.kpi.department_id ? (nameOfDept.get(r.kpi.department_id) ?? null) : null,
      owner: r.kpi.owner_user_id ? { id: r.kpi.owner_user_id, name: nameOfUser.get(r.kpi.owner_user_id) ?? null } : null,
      target: num(r.kpi.target_value),
      actual: r.actual,
      gap: r.gap,
      unitSymbol: r.kpi.unit_symbol,
      achievement: r.achievement,
      periodEnd: r.kpi.period_end,
    });
    const soon = new Date(now.getTime() + 14 * 86_400_000);
    const attention = rows
      .filter((r) => (r.achievement !== null && r.achievement < 70) || (r.achievement === null && r.kpi.period_end < soon))
      .sort((a, b) => (a.achievement ?? -1) - (b.achievement ?? -1))
      .slice(0, 10)
      .map(describe);
    const top = [...measuredRows]
      .sort((a, b) => (b.achievement as number) - (a.achievement as number))
      .slice(0, 5)
      .map(describe);

    const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const trend: { label: string; measured: number; averageAchievement: number | null }[] = [];
    for (let cursor = new Date(start); cursor <= end && cursor <= now; cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))) {
      const monthEnd = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1) - 1);
      const live = kpis.filter((k) => k.period_start <= monthEnd && k.period_end >= cursor);
      const values = live
        .map((k) => asOf(k, monthEnd).achievement)
        .filter((v): v is number => v !== null);
      trend.push({
        label: `${MONTH[cursor.getUTCMonth()]} ${String(cursor.getUTCFullYear()).slice(2)}`,
        measured: values.length,
        averageAchievement: mean(values),
      });
    }

    const enteredBy = await this.prisma.users.findMany({
      where: { id: { in: [...new Set(remarks.map((r) => r.entered_by_id))] } },
      select: { id: true, full_name: true },
    });
    const kpiName = new Map(kpis.map((k) => [k.id, k.name]));
    const firstFy = firstPeriod._min.period_start
      ? (firstPeriod._min.period_start.getUTCMonth() >= 3 ? firstPeriod._min.period_start.getUTCFullYear() : firstPeriod._min.period_start.getUTCFullYear() - 1)
      : currentFy;

    return {
      filters: {
        fy,
        financialYears: Array.from({ length: Math.max(1, currentFy - firstFy + 1) }, (_, i) => currentFy - i),
        month: query.month ?? null,
      },
      overview: { active: kpis.length, ...summary(rows), notMeasured: rows.length - measuredRows.length },
      byDepartment,
      byOwner,
      top,
      attention,
      trend,
      remarks: remarks.map((r) => ({
        id: r.id,
        kpiId: r.kpi_id,
        kpi: kpiName.get(r.kpi_id) ?? null,
        remarks: r.remarks,
        at: r.created_at,
        by: enteredBy.find((u) => u.id === r.entered_by_id)?.full_name ?? null,
      })),
    };
  }

  // ------------------------------------------------------------- internals

  /**
   * One audit row, in the same transaction as the change when `db` is the
   * transaction client. Errors propagate, so a change that cannot be recorded
   * does not commit.
   */
  private audit(
    userId: string,
    action: string,
    kpiId: string,
    before: unknown,
    after: unknown,
    db: Parameters<typeof writeAudit>[0] = this.prisma,
    extra: { reason?: string | null; description?: string } = {},
  ) {
    return writeAudit(db, { userId, action, entity: 'kpi', entityId: kpiId, before, after, ...extra });
  }

  /** The fields an edit really changed, old against new, or null when nothing moved. */
  private diff(kpi: Record<string, unknown>, dto: UpdateKpiDto) {
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const norm = (v: unknown): string => {
      if (v === null || v === undefined) return '';
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      if (typeof v === 'object') return JSON.stringify(v);
      const n = Number(v);
      if (Number.isFinite(n) && String(v).trim() !== '') return String(n);
      return /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : String(v);
    };
    for (const [key, value] of Object.entries(dto)) {
      if (value === undefined) continue;
      const current = kpi[key];
      const same = norm(current) === norm(value);
      if (!same) {
        before[key] = current ?? null;
        after[key] = value;
      }
    }
    return Object.keys(after).length ? { before, after } : null;
  }

  /**
   * Refuse a second live KPI with the same name for the same owner, department
   * or project in an overlapping period. Names compare case-insensitively and
   * DELETED rows do not count. Throws `BadRequestException` naming the clash.
   */
  private async assertNoDuplicate(
    target: { scope: kpi_scope_enum; owner_user_id: string | null; department_id: string | null; project_id: string | null },
    name: string,
    start: Date,
    end: Date,
    excludeId?: string,
  ) {
    const same =
      target.scope === 'INDIVIDUAL'
        ? { owner_user_id: target.owner_user_id }
        : target.scope === 'DEPARTMENT'
          ? { department_id: target.department_id }
          : { project_id: target.project_id };
    const clash = await this.prisma.kpis.findFirst({
      where: {
        scope: target.scope,
        ...same,
        name: { equals: name.trim(), mode: 'insensitive' },
        status: { not: 'DELETED' },
        period_start: { lte: end },
        period_end: { gte: start },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });
    if (clash) {
      throw new BadRequestException(`A KPI named "${name.trim()}" already covers this period for the same owner`);
    }
  }

  /**
   * Achievement and score for one KPI as it stands.
   *
   * Null score means nothing has been entered yet, which is not zero: the PS
   * Score leaves it out rather than counting it as a failure.
   */
  private measure(
    kpi: MeasurableKpi,
    milestones: { weight: Prisma.Decimal; completed_at: Date | null }[],
    update: MeasurableUpdate | null,
  ) {
    const config = this.configOf(kpi);
    let achievement: number | null = null;
    let actual: number | null = null;

    if (kpi.mode === 'MILESTONE') {
      achievement = milestoneAchievement(
        milestones.map((row) => ({
          weight: Number(row.weight),
          completed: row.completed_at !== null,
        })),
      );
    } else if (update) {
      if (kpi.mode === 'QUANTITATIVE' && update.actual_value !== null) {
        actual = Number(update.actual_value);
        const target = num(kpi.target_value);
        achievement =
          target === null
            ? null
            : quantitativeAchievement(
                target,
                actual,
                kpi.direction ?? kpi_direction_enum.HIGHER_IS_BETTER,
                num(kpi.baseline_value),
              );
      } else if (kpi.mode === 'BINARY' && update.binary_done !== null) {
        achievement = binaryAchievement(update.binary_done);
      } else if (kpi.mode === 'RATING' && update.rating !== null) {
        achievement = ratingAchievement(update.rating, config.max_rating ?? 5);
      }
    }

    return {
      actual_value: actual,
      rating: update?.rating ?? null,
      achievement,
      score: kpiScore(achievement, kpi.scoring_method, config, update?.rating ?? null),
    };
  }

  private configOf(kpi: { scoring_config: Prisma.JsonValue }): KpiScoringConfig {
    return (kpi.scoring_config ?? {}) as KpiScoringConfig;
  }

  private async loadKpi(id: string) {
    const kpi = await this.prisma.kpis.findUnique({ where: { id } });
    if (!kpi) throw new NotFoundException('KPI not found');
    return kpi;
  }

  /** Exactly one target per scope, because a KPI that is both a person's and a
   * project's has no defined owner for the PS Score. */
  private assertScopeShape(dto: CreateKpiDto) {
    const required: Record<kpi_scope_enum, keyof CreateKpiDto> = {
      INDIVIDUAL: 'owner_user_id',
      DEPARTMENT: 'department_id',
      PROJECT: 'project_id',
    };
    const field = required[dto.scope];
    if (!dto[field]) {
      throw new BadRequestException(`A ${dto.scope} KPI needs ${field}`);
    }
    if (dto.scope !== 'INDIVIDUAL' && dto.owner_user_id) {
      throw new BadRequestException(
        'A shared KPI is allocated through contributions, not an owner',
      );
    }
    if (dto.scope !== 'PROJECT' && dto.project_id) {
      throw new BadRequestException('Only a project KPI carries a project');
    }
  }

  /** The mode decides which fields have to be there and which methods are
   * legal. One table, checked on create and on a draft edit. */
  private assertModeShape(
    mode: kpi_mode_enum,
    method: kpi_scoring_method_enum,
    fields: {
      target_value?: number;
      direction?: string;
      unit_label?: string;
      milestones?: unknown[];
    },
  ) {
    const rule = MODE_RULES[mode];
    if (!rule.methods.includes(method)) {
      throw new BadRequestException(
        `A ${mode} KPI is scored by ${rule.methods.join(' or ')}, not ${method}`,
      );
    }
    if (rule.needsTarget && fields.target_value === undefined) {
      throw new BadRequestException(`A ${mode} KPI needs a target`);
    }
    if (rule.needsTarget && !fields.unit_label) {
      throw new BadRequestException('A target needs a unit to mean anything');
    }
    if (rule.needsDirection && !fields.direction) {
      throw new BadRequestException(
        'Choose whether higher, lower, or exact is the good outcome',
      );
    }
    if (rule.needsMilestones && !(fields.milestones ?? []).length) {
      throw new BadRequestException('A milestone KPI needs its stages');
    }
    if (!rule.needsMilestones && (fields.milestones ?? []).length) {
      throw new BadRequestException(`A ${mode} KPI has no milestones`);
    }
  }

  private assertShares(shares: { share: number }[]) {
    const total = shares.reduce((sum, entry) => sum + entry.share, 0);
    if (total > 100 + WEIGHT_TOLERANCE) {
      throw new BadRequestException(
        `Contribution shares total ${total}%, which is more than the outcome`,
      );
    }
  }

  /** The owning department, which is what department scope filters on. Taken
   * from the owner when it was not given, the way a project takes one. */
  private async resolveDepartment(dto: CreateKpiDto): Promise<string | null> {
    if (dto.department_id) {
      const department = await this.prisma.departments.findUnique({
        where: { id: dto.department_id },
        select: { id: true },
      });
      if (!department) throw new NotFoundException('Department not found');
      return department.id;
    }
    if (!dto.owner_user_id) return null;
    const owner = await this.prisma.users.findFirst({
      where: { id: dto.owner_user_id, deleted_at: null },
      select: { department_id: true },
    });
    if (!owner) throw new NotFoundException('Owner not found');
    return owner.department_id;
  }

  /**
   * The KPI's creator, or an authority whose reach covers its department: MD,
   * EA, and PA anywhere, HOD and Department Controller in their own
   * departments. Throws `ForbiddenException` for anyone else.
   */
  private async assertCanManage(
    kpi: { created_by_id: string; department_id: string | null },
    user: JwtPayload,
  ) {
    if (kpi.created_by_id === user.sub) return;
    if (isRestrictedFromDigitalMarketing(user.role) && kpi.department_id) {
      const dept = await this.prisma.departments.findUnique({
        where: { id: kpi.department_id },
        select: { name: true },
      });
      if (isDigitalMarketingDepartment(dept?.name)) {
        throw new ForbiddenException('Only the author or an authority over its department can change this KPI');
      }
    }
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    if (canActOnDepartment(user.role, scope, kpi.department_id)) return;
    throw new ForbiddenException('Only the author or an authority over its department can change this KPI');
  }

  /** The INDIVIDUAL KPIs holding a share of `ownerId`'s allocation in a period. */
  private allocatingKpis(ownerId: string, start: Date, end: Date) {
    return this.prisma.kpis.findMany({
      where: allocatingWhere(ownerId, start, end),
      select: { id: true, name: true, weight: true, status: true, weight_customized: true },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    });
  }

  /** Re-split a system managed set and write one audit row per KPI that moved. */
  private async rebalance(
    tx: Prisma.TransactionClient,
    ownerId: string,
    start: Date,
    end: Date,
    actorId: string,
  ) {
    const moved = await rebalanceSet(tx, ownerId, start, end);
    for (const m of moved) {
      await this.audit(actorId, 'KPI_WEIGHT_REBALANCED', m.id, { weight: m.before }, { weight: m.after, owner_user_id: ownerId }, tx, {
        description: `Weight of "${m.name}" re-split equally`,
      });
    }
    return moved;
  }

  /** Whoever the KPI is measuring: its owner, or anybody holding a share of a
   * shared one. */
  private async canRecord(
    kpi: { id: string; owner_user_id: string | null },
    user: JwtPayload,
  ) {
    if (kpi.owner_user_id === user.sub) return true;
    const share = await this.prisma.kpi_contributions.findUnique({
      where: { kpi_id_user_id: { kpi_id: kpi.id, user_id: user.sub } },
      select: { id: true },
    });
    return share !== null;
  }

  /** A rating comes from somebody other than the person being rated: the
   * author, or a role senior enough to review. */
  private async canReview(
    kpi: { created_by_id: string; owner_user_id: string | null; department_id: string | null },
    user: JwtPayload,
  ) {
    if (kpi.owner_user_id === user.sub) return false;
    if (kpi.created_by_id === user.sub) return true;
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    return canActOnDepartment(user.role, scope, kpi.department_id);
  }

  private async assertCanRead(
    kpi: { owner_user_id: string | null; department_id: string | null; created_by_id: string; id: string },
    user: JwtPayload,
  ) {
    if (kpi.owner_user_id === user.sub || kpi.created_by_id === user.sub) return;
    if (isRestrictedFromDigitalMarketing(user.role) && kpi.department_id) {
      const dept = await this.prisma.departments.findUnique({
        where: { id: kpi.department_id },
        select: { name: true },
      });
      if (isDigitalMarketingDepartment(dept?.name)) {
        throw new ForbiddenException('Outside your department scope');
      }
    }
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    if (scope.unrestricted) return;
    if (kpi.department_id && scope.departmentIds.includes(kpi.department_id)) return;
    const share = await this.prisma.kpi_contributions.findUnique({
      where: { kpi_id_user_id: { kpi_id: kpi.id, user_id: user.sub } },
      select: { id: true },
    });
    if (share) return;
    throw new ForbiddenException('Outside your department scope');
  }

  /**
   * The widest set of KPIs a caller may list.
   *
   * Department scope answers it for anyone who supervises. Everyone else gets
   * the KPIs that are theirs, by ownership or by allocation, which is why the
   * employee case is an OR rather than an empty result.
   */
  private async visibilityFilter(user: JwtPayload): Promise<Prisma.kpisWhereInput> {
    const scope = await this.departmentScope.resolveDepartmentScope(user);
    const dmCondition: Prisma.kpisWhereInput[] = [];

    if (isRestrictedFromDigitalMarketing(user.role)) {
      const dmDepts = await this.prisma.departments.findMany({
        where: { name: { contains: 'Digital Marketing', mode: 'insensitive' } },
        select: { id: true },
      });
      const dmIds = dmDepts.map((d) => d.id);
      if (dmIds.length > 0) {
        dmCondition.push({
          OR: [
            { department_id: null },
            { department_id: { notIn: dmIds } },
          ],
        });
      }
    }

    if (scope.unrestricted) {
      if (dmCondition.length > 0) {
        return { AND: dmCondition };
      }
      return {};
    }

    const shares = await this.prisma.kpi_contributions.findMany({
      where: { user_id: user.sub },
      select: { kpi_id: true },
    });

    return {
      AND: [
        ...dmCondition,
        {
          OR: [
            { owner_user_id: user.sub },
            { created_by_id: user.sub },
            { id: { in: shares.map((row) => row.kpi_id) } },
            ...(scope.departmentIds.length
              ? [{ department_id: { in: scope.departmentIds } }]
              : []),
          ],
        },
      ],
    };
  }
}

/** The columns `measure` reads, so it can be handed a full row or a projection. */
type MeasurableKpi = {
  mode: kpi_mode_enum;
  scoring_method: kpi_scoring_method_enum;
  direction: kpi_direction_enum | null;
  target_value: Prisma.Decimal | null;
  baseline_value: Prisma.Decimal | null;
  scoring_config: Prisma.JsonValue;
};

type MeasurableUpdate = {
  actual_value: Prisma.Decimal | null;
  binary_done: boolean | null;
  rating: number | null;
};

/** First and last day of a month as `@db.Date` values, for overlap tests. */
function monthWindow(year: number, month: number): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 0)),
  };
}

type KpiMeasured = {
  actual_value: number | null;
  rating: number | null;
  achievement: number | null;
  score: number | null;
  /** How far the actual still is from the target, in the KPI's own unit, or null when not measurable. */
  gap: number | null;
  last_update_at: Date | null;
  /** Every figure is typed in by a person; no KPI is fed from another system. */
  data_source: 'MANUAL';
};

/** What is left to close, respecting direction: lower-is-better only has a gap while above target. */
function gapOf(
  kpi: { mode: kpi_mode_enum; direction: kpi_direction_enum | null; target_value: Prisma.Decimal | null },
  actual: number | null,
): number | null {
  const target = num(kpi.target_value);
  if (kpi.mode !== 'QUANTITATIVE' || target === null || actual === null) return null;
  const raw =
    kpi.direction === 'LOWER_IS_BETTER'
      ? actual - target
      : kpi.direction === 'EXACT_TARGET'
        ? Math.abs(actual - target)
        : target - actual;
  return Math.round(Math.max(0, raw) * 10000) / 10000;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
