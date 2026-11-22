import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { notification_type_enum, Prisma, role_enum } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { writeAudit } from '../../common/helpers/audit.helper';
import { attachUsers, lookupUsers } from '../../common/helpers/user-lookup.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { UploadedFile } from '../../common/types/uploaded-file.type';
import { DocumentsService } from '../documents/documents.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  AssetRequestDto, DecideAssetRequestDto, FinishMaintenanceDto, LifecycleListQuery, RegisterLifecycleDto,
  StartMaintenanceDto, UpdateLifecycleDto,
} from './dto/asset-lifecycle.dto';
import { LIFECYCLE_TYPES, RequestKind, isFinal, maintenanceBlocker, requestBlocker } from './asset-lifecycle-rules';

const OFFICE_ROLES: role_enum[] = [role_enum.EA, role_enum.PA, role_enum.MD];
const day = (v?: string) => (v ? new Date(`${v.slice(0, 10)}T00:00:00.000Z`) : null);

/**
 * Lifecycle of a company asset: identity and purchase details, who holds it and
 * which department it sits in, repair, and the sensitive moves (department
 * transfer, retirement, disposal) that need a second person's approval.
 *
 * Built beside `company_assets`, not into it. The lifecycle row is optional, so
 * every existing asset, password and document keeps working unchanged. Custody
 * is still `company_assets.owner_id` and still moves through the existing
 * handover flow; this service only reads those handovers into the timeline.
 * History is append only: a move adds an `asset_events` row and never edits one.
 *
 * Reading is the holder, EA, PA, MD and HR (the rule the assets module already
 * applies). Writing is the holder and EA, PA, MD. Approving is EA, PA and MD,
 * and never the person who asked.
 */
@Injectable()
export class AssetLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: DocumentsService,
    private readonly notifications: NotificationsService,
  ) {}

  /** The asset record page: status, custodian, department, timeline, requests and files. Throws 403 if the caller may not see this asset. */
  async get(assetId: string, user: JwtPayload) {
    const asset = await this.load(assetId, user, 'read');
    const [lifecycle, events, handovers, requests, docs] = await Promise.all([
      this.prisma.asset_lifecycle.findUnique({ where: { asset_id: assetId } }),
      this.prisma.asset_events.findMany({ where: { asset_id: assetId }, orderBy: { created_at: 'desc' } }),
      this.prisma.asset_handovers.findMany({ where: { asset_id: assetId }, orderBy: { created_at: 'desc' } }),
      this.prisma.asset_requests.findMany({ where: { asset_id: assetId }, orderBy: { created_at: 'desc' } }),
      this.documents.list('asset', assetId),
    ]);

    const people = await lookupUsers(this.prisma, [
      asset.owner_id,
      ...events.flatMap((e) => [e.from_user_id, e.to_user_id, e.by_id]),
      ...handovers.flatMap((h) => [h.from_user_id, h.to_user_id, h.initiated_by_id]),
      ...requests.flatMap((r) => [r.requested_by_id, r.decided_by_id, r.to_user_id]),
    ]);
    const who = (id: string | null) => (id ? people.get(id) ?? null : null);

    const deptIds = [lifecycle?.department_id, ...events.flatMap((e) => [e.from_department_id, e.to_department_id]), ...requests.map((r) => r.to_department_id)].filter((d): d is string => !!d);
    const depts = deptIds.length ? await this.prisma.departments.findMany({ where: { id: { in: deptIds } }, select: { id: true, name: true } }) : [];
    const dept = (id: string | null) => (id ? depts.find((d) => d.id === id)?.name ?? null : null);

    const timeline = [
      ...events.map((e) => ({
        id: e.id, at: e.created_at, kind: e.kind, note: e.note, cost: e.cost?.toFixed(2) ?? null, by: who(e.by_id),
        from_user: who(e.from_user_id), to_user: who(e.to_user_id), from_department: dept(e.from_department_id), to_department: dept(e.to_department_id),
      })),
      ...handovers.map((h) => ({
        id: h.id, at: h.completed_at ?? h.created_at, kind: h.completed_at ? 'HANDOVER_COMPLETED' : 'HANDOVER_PENDING', note: null, cost: null, by: who(h.initiated_by_id),
        from_user: who(h.from_user_id), to_user: who(h.to_user_id), from_department: null, to_department: null,
      })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime());

    const office = OFFICE_ROLES.includes(user.role);
    const canWrite = office || asset.owner_id === user.sub;
    return {
      asset: { id: asset.id, label: asset.label, asset_type: asset.asset_type, notes: asset.notes, created_at: asset.created_at },
      custodian: who(asset.owner_id),
      department: lifecycle ? { id: lifecycle.department_id, name: dept(lifecycle.department_id) } : null,
      lifecycle: lifecycle && { ...lifecycle, purchase_cost: lifecycle.purchase_cost?.toFixed(2) ?? null },
      timeline,
      requests: requests.map((r) => ({ ...r, requested_by: who(r.requested_by_id), decided_by: who(r.decided_by_id), to_department: dept(r.to_department_id) })),
      documents: docs,
      permissions: {
        register: canWrite && !lifecycle && (LIFECYCLE_TYPES as readonly string[]).includes(asset.asset_type),
        edit: canWrite && !!lifecycle && !isFinal(lifecycle.availability),
        request: canWrite && !!lifecycle && lifecycle.availability !== 'DISPOSED',
        decide: office,
        edit_cost: office,
      },
    };
  }

  /**
   * The register: assets with a lifecycle record, filtered, sorted and paged.
   * Office roles see every asset; everyone else sees the assets they hold.
   */
  async list(q: LifecycleListQuery, user: JwtPayload) {
    const office = OFFICE_ROLES.includes(user.role);
    const where: Prisma.asset_lifecycleWhereInput = {};
    if (!office) {
      const mine = await this.prisma.company_assets.findMany({ where: { owner_id: user.sub, deleted_at: null }, select: { id: true } });
      where.asset_id = { in: mine.map((a) => a.id) };
    }
    if (q.availability) where.availability = q.availability;
    if (q.condition) where.condition = q.condition;
    if (q.departmentId) where.department_id = q.departmentId;
    if (q.q?.trim()) {
      const term = q.q.trim();
      const byLabel = await this.prisma.company_assets.findMany({ where: { deleted_at: null, label: { contains: term, mode: 'insensitive' } }, select: { id: true }, take: 200 });
      where.OR = [
        { asset_tag: { contains: term, mode: 'insensitive' } },
        { category: { contains: term, mode: 'insensitive' } },
        { make_model: { contains: term, mode: 'insensitive' } },
        { serial_number: { contains: term, mode: 'insensitive' } },
        { asset_id: { in: byLabel.map((a) => a.id) } },
      ];
    }
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 25;
    const [total, rows] = await Promise.all([
      this.prisma.asset_lifecycle.count({ where }),
      this.prisma.asset_lifecycle.findMany({
        where, orderBy: { [q.sort ?? 'created_at']: q.dir ?? 'desc' }, skip: (page - 1) * pageSize, take: pageSize,
      }),
    ]);
    const assets = await this.prisma.company_assets.findMany({ where: { id: { in: rows.map((r) => r.asset_id) } }, select: { id: true, label: true, owner_id: true, asset_type: true } });
    const withOwner = await attachUsers(this.prisma, assets, ['owner_id']);
    const deptIds = rows.map((r) => r.department_id).filter((d): d is string => !!d);
    const depts = deptIds.length ? await this.prisma.departments.findMany({ where: { id: { in: deptIds } }, select: { id: true, name: true } }) : [];
    const items = rows.map((r) => {
      const a = withOwner.find((x) => x.id === r.asset_id);
      return { ...r, purchase_cost: r.purchase_cost?.toFixed(2) ?? null, label: a?.label ?? null, asset_type: a?.asset_type ?? null, custodian: a?.owner_id ?? null, department: depts.find((d) => d.id === r.department_id)?.name ?? null };
    });
    return { items, total, page, pageSize };
  }

  /** Requests waiting for a decision, for the approvers. Throws 403 for anyone else. */
  async pending(user: JwtPayload) {
    if (!OFFICE_ROLES.includes(user.role)) throw new ForbiddenException('Only the MD, EA or PA decides asset requests');
    const rows = await this.prisma.asset_requests.findMany({ where: { status: 'PENDING' }, orderBy: { created_at: 'asc' } });
    const assets = await this.prisma.company_assets.findMany({ where: { id: { in: rows.map((r) => r.asset_id) } }, select: { id: true, label: true } });
    const withUser = await attachUsers(this.prisma, rows, ['requested_by_id']);
    return withUser.map((r) => ({ ...r, label: assets.find((a) => a.id === r.asset_id)?.label ?? null }));
  }

  /** Give an asset its identity. One lifecycle per asset; the tag is unique company wide. Throws 409 if either is taken. */
  async register(assetId: string, dto: RegisterLifecycleDto, user: JwtPayload) {
    const asset = await this.load(assetId, user, 'write');
    if (!(LIFECYCLE_TYPES as readonly string[]).includes(asset.asset_type)) throw new BadRequestException('Passwords and documents have no lifecycle; register hardware, licences or other items');
    if (dto.purchaseCost !== undefined && !OFFICE_ROLES.includes(user.role)) throw new ForbiddenException('Only the MD, EA or PA records what an asset cost');
    if (dto.departmentId) await this.assertDepartment(dto.departmentId);
    this.assertDates(dto.purchaseDate, dto.warrantyUntil);
    const tag = dto.assetTag.trim().toUpperCase();
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.asset_lifecycle.create({
          data: {
            asset_id: assetId, asset_tag: tag, category: dto.category.trim(), make_model: dto.makeModel?.trim() || null, serial_number: dto.serialNumber?.trim() || null,
            specifications: dto.specifications?.trim() || null, purchase_date: day(dto.purchaseDate), purchase_cost: dto.purchaseCost ? new Prisma.Decimal(dto.purchaseCost) : null,
            supplier: dto.supplier?.trim() || null, warranty_until: day(dto.warrantyUntil), next_service_due: day(dto.nextServiceDue),
            condition: dto.condition ?? 'GOOD', availability: dto.availability ?? 'IN_USE', department_id: dto.departmentId ?? null, registered_by_id: user.sub,
          },
        });
        await tx.asset_events.create({ data: { asset_id: assetId, kind: 'REGISTERED', to_user_id: asset.owner_id, to_department_id: dto.departmentId ?? null, note: `Tag ${tag}`, by_id: user.sub } });
        await writeAudit(tx, { userId: user.sub, action: 'ASSET_REGISTERED', entity: 'asset_lifecycle', entityId: assetId, after: { asset_tag: tag, category: dto.category, condition: dto.condition ?? 'GOOD' } });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('That asset tag or asset is already registered');
      throw e;
    }
    return this.get(assetId, user);
  }

  /**
   * Edit identity and purchase details, condition or availability. Cost is for
   * the oversight roles. Condition changes land in the history; retired and
   * disposed assets are frozen.
   */
  async update(assetId: string, dto: UpdateLifecycleDto, user: JwtPayload) {
    await this.load(assetId, user, 'write');
    const row = await this.lifecycle(assetId);
    if (isFinal(row.availability)) throw new BadRequestException(`A ${row.availability.toLowerCase()} asset takes no more changes`);
    if (row.availability === 'IN_REPAIR' && dto.availability) throw new BadRequestException('Finish the repair before changing availability');
    if (dto.purchaseCost !== undefined && !OFFICE_ROLES.includes(user.role)) throw new ForbiddenException('Only the MD, EA or PA records what an asset cost');
    this.assertDates(dto.purchaseDate ?? row.purchase_date?.toISOString(), dto.warrantyUntil ?? row.warranty_until?.toISOString());

    const data: Prisma.asset_lifecycleUpdateInput = {
      ...(dto.category !== undefined && { category: dto.category.trim() }),
      ...(dto.makeModel !== undefined && { make_model: dto.makeModel.trim() || null }),
      ...(dto.serialNumber !== undefined && { serial_number: dto.serialNumber.trim() || null }),
      ...(dto.specifications !== undefined && { specifications: dto.specifications.trim() || null }),
      ...(dto.purchaseDate !== undefined && { purchase_date: day(dto.purchaseDate) }),
      ...(dto.purchaseCost !== undefined && { purchase_cost: new Prisma.Decimal(dto.purchaseCost) }),
      ...(dto.supplier !== undefined && { supplier: dto.supplier.trim() || null }),
      ...(dto.warrantyUntil !== undefined && { warranty_until: day(dto.warrantyUntil) }),
      ...(dto.nextServiceDue !== undefined && { next_service_due: day(dto.nextServiceDue) }),
      ...(dto.condition !== undefined && { condition: dto.condition }),
      ...(dto.availability !== undefined && { availability: dto.availability }),
      updated_at: new Date(),
    };
    const conditionChanged = dto.condition !== undefined && dto.condition !== row.condition;
    const availabilityChanged = dto.availability !== undefined && dto.availability !== row.availability;
    await this.prisma.$transaction(async (tx) => {
      await tx.asset_lifecycle.update({ where: { asset_id: assetId }, data });
      if (conditionChanged) await tx.asset_events.create({ data: { asset_id: assetId, kind: 'CONDITION_CHANGED', note: `${row.condition} to ${dto.condition}${dto.note ? `: ${dto.note.trim()}` : ''}`, by_id: user.sub } });
      if (availabilityChanged) await tx.asset_events.create({ data: { asset_id: assetId, kind: 'AVAILABILITY_CHANGED', note: `${row.availability} to ${dto.availability}`, by_id: user.sub } });
      await writeAudit(tx, {
        userId: user.sub, action: 'ASSET_UPDATED', entity: 'asset_lifecycle', entityId: assetId,
        before: { condition: row.condition, availability: row.availability, purchase_cost: row.purchase_cost?.toFixed(2) ?? null },
        after: { ...(dto.condition !== undefined && { condition: dto.condition }), ...(dto.availability !== undefined && { availability: dto.availability }), ...(dto.purchaseCost !== undefined && { purchase_cost: dto.purchaseCost }) },
      });
    });
    return this.get(assetId, user);
  }

  /** Send the asset for repair. Throws 400 if it is retired, disposed or already in repair. */
  async startMaintenance(assetId: string, dto: StartMaintenanceDto, user: JwtPayload) {
    await this.load(assetId, user, 'write');
    const row = await this.lifecycle(assetId);
    const blocker = maintenanceBlocker('START', row.availability);
    if (blocker) throw new BadRequestException(blocker);
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.asset_lifecycle.updateMany({ where: { asset_id: assetId, availability: row.availability }, data: { availability: 'IN_REPAIR', updated_at: new Date() } });
      if (moved.count !== 1) throw new ConflictException('The asset changed while you were sending it for repair');
      await tx.asset_events.create({ data: { asset_id: assetId, kind: 'MAINTENANCE_STARTED', note: dto.note.trim(), by_id: user.sub } });
      await writeAudit(tx, { userId: user.sub, action: 'ASSET_MAINTENANCE_STARTED', entity: 'asset_lifecycle', entityId: assetId, before: { availability: row.availability }, after: { availability: 'IN_REPAIR' }, reason: dto.note.trim() });
    });
    return this.get(assetId, user);
  }

  /** Bring it back from repair, recording the cost, the next service date and its condition. Cost is for the oversight roles. */
  async finishMaintenance(assetId: string, dto: FinishMaintenanceDto, user: JwtPayload) {
    await this.load(assetId, user, 'write');
    const row = await this.lifecycle(assetId);
    const blocker = maintenanceBlocker('FINISH', row.availability);
    if (blocker) throw new BadRequestException(blocker);
    if (dto.cost !== undefined && !OFFICE_ROLES.includes(user.role)) throw new ForbiddenException('Only the MD, EA or PA records repair cost');
    const cost = dto.cost ? new Prisma.Decimal(dto.cost) : null;
    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.asset_lifecycle.updateMany({
        where: { asset_id: assetId, availability: 'IN_REPAIR' },
        data: { availability: 'IN_USE', updated_at: new Date(), ...(dto.condition && { condition: dto.condition }), ...(dto.nextServiceDue && { next_service_due: day(dto.nextServiceDue) }) },
      });
      if (moved.count !== 1) throw new ConflictException('The asset changed while you were closing the repair');
      await tx.asset_events.create({ data: { asset_id: assetId, kind: 'MAINTENANCE_FINISHED', note: dto.note?.trim() || null, cost, by_id: user.sub } });
      await writeAudit(tx, { userId: user.sub, action: 'ASSET_MAINTENANCE_FINISHED', entity: 'asset_lifecycle', entityId: assetId, before: { availability: 'IN_REPAIR' }, after: { availability: 'IN_USE', cost: cost?.toFixed(2) ?? null } });
    });
    return this.get(assetId, user);
  }

  /**
   * Ask to move the asset to another department, retire it, or dispose of it.
   * Nothing changes until an approver decides. One open request of a kind per
   * asset. Throws 400 if the asset's state does not allow it, 409 on a duplicate.
   */
  async request(assetId: string, dto: AssetRequestDto, user: JwtPayload) {
    const asset = await this.load(assetId, user, 'write');
    const row = await this.lifecycle(assetId);
    const kind = dto.kind as RequestKind;
    const blocker = requestBlocker(kind, row.availability);
    if (blocker) throw new BadRequestException(blocker);
    if (kind === 'DEPARTMENT_TRANSFER') {
      if (!dto.toDepartmentId) throw new BadRequestException('Choose the department to move it to');
      if (dto.toDepartmentId === row.department_id) throw new BadRequestException('It is already in that department');
      await this.assertDepartment(dto.toDepartmentId);
    }
    if (kind === 'DISPOSE' && !dto.disposalMethod?.trim()) throw new BadRequestException('Say how it will be disposed of');
    const open = await this.prisma.asset_requests.findFirst({ where: { asset_id: assetId, kind, status: 'PENDING' }, select: { id: true } });
    if (open) throw new ConflictException('There is already a pending request of this kind for this asset');

    await this.prisma.$transaction(async (tx) => {
      const r = await tx.asset_requests.create({
        data: { asset_id: assetId, kind, reason: dto.reason.trim(), disposal_method: dto.disposalMethod?.trim() || null, to_department_id: kind === 'DEPARTMENT_TRANSFER' ? (dto.toDepartmentId ?? null) : null, requested_by_id: user.sub },
      });
      await writeAudit(tx, { userId: user.sub, action: `ASSET_${kind}_REQUESTED`, entity: 'asset_lifecycle', entityId: assetId, after: { request: r.id, kind }, reason: dto.reason.trim() });
    });
    const approvers = await this.prisma.users.findMany({ where: { role: { in: OFFICE_ROLES }, is_active: true, deleted_at: null, id: { not: user.sub } }, select: { id: true } });
    await this.notifications.notifyMany(approvers.map((a) => ({
      recipientId: a.id, type: notification_type_enum.REVIEW_REQUESTED, title: 'Asset request awaiting approval',
      message: `${asset.label}: ${kind.toLowerCase().replace('_', ' ')}`, entityType: 'asset_item' as const, entityId: assetId,
    })));
    return this.get(assetId, user);
  }

  /**
   * Approve or reject. Only EA, PA and MD, never the requester. The first
   * decision wins (409 for the second). Rejecting needs a comment. Approving
   * applies the change and writes the history in the same transaction.
   */
  async decide(assetId: string, requestId: string, dto: DecideAssetRequestDto, user: JwtPayload) {
    if (!OFFICE_ROLES.includes(user.role)) throw new ForbiddenException('Only the MD, EA or PA decides asset requests');
    const asset = await this.load(assetId, user, 'read');
    const req = await this.prisma.asset_requests.findFirst({ where: { id: requestId, asset_id: assetId } });
    if (!req) throw new NotFoundException('Request not found');
    if (req.status !== 'PENDING') throw new ConflictException('This request has already been decided');
    if (req.requested_by_id === user.sub) throw new ForbiddenException('You cannot approve your own request');
    const comment = dto.comment?.trim();
    if (dto.decision === 'REJECT' && !comment) throw new BadRequestException('Say why it is rejected');
    const row = await this.lifecycle(assetId);

    if (dto.decision === 'APPROVE') {
      const blocker = requestBlocker(req.kind as RequestKind, row.availability);
      if (blocker) throw new BadRequestException(`Cannot approve: ${blocker.toLowerCase()}`);
    }

    await this.prisma.$transaction(async (tx) => {
      const won = await tx.asset_requests.updateMany({
        where: { id: requestId, status: 'PENDING' },
        data: { status: dto.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', decided_by_id: user.sub, decided_at: new Date(), decision_comment: comment || null },
      });
      if (won.count !== 1) throw new ConflictException('This request has already been decided');

      if (dto.decision === 'APPROVE') {
        const now = new Date();
        if (req.kind === 'DEPARTMENT_TRANSFER') {
          await tx.asset_lifecycle.update({ where: { asset_id: assetId }, data: { department_id: req.to_department_id, updated_at: now } });
          await tx.asset_events.create({ data: { asset_id: assetId, kind: 'DEPARTMENT_TRANSFERRED', from_department_id: row.department_id, to_department_id: req.to_department_id, note: req.reason, by_id: user.sub } });
        } else if (req.kind === 'RETIRE') {
          await tx.asset_lifecycle.update({ where: { asset_id: assetId }, data: { availability: 'RETIRED', retired_at: now, updated_at: now } });
          await tx.asset_events.create({ data: { asset_id: assetId, kind: 'RETIRED', note: req.reason, by_id: user.sub } });
        } else {
          await tx.asset_lifecycle.update({ where: { asset_id: assetId }, data: { availability: 'DISPOSED', disposal_method: req.disposal_method, disposed_at: now, updated_at: now } });
          await tx.asset_events.create({ data: { asset_id: assetId, kind: 'DISPOSED', note: `${req.disposal_method}: ${req.reason}`, by_id: user.sub } });
        }
      }
      await writeAudit(tx, {
        userId: user.sub, action: `ASSET_${req.kind}_${dto.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED'}`, entity: 'asset_lifecycle', entityId: assetId,
        before: { request: requestId, status: 'PENDING' }, after: { request: requestId, status: dto.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED' }, reason: comment || null,
      });
    });
    await this.notifications.notifyMany([{
      recipientId: req.requested_by_id, type: notification_type_enum.REMARKS_ADDED,
      title: `Asset request ${dto.decision === 'APPROVE' ? 'approved' : 'rejected'}`, message: `${asset.label}${comment ? `: ${comment}` : ''}`,
      entityType: 'asset_item' as const, entityId: assetId,
    }]);
    return this.get(assetId, user);
  }

  /** Invoices, warranty cards, manuals, service records. The holder and the office roles upload. */
  async addDocument(assetId: string, file: UploadedFile | undefined, kind: string, note: string | undefined, user: JwtPayload) {
    await this.load(assetId, user, 'write');
    return this.documents.attach('asset', assetId, file, kind, note, user);
  }

  async listDocuments(assetId: string, user: JwtPayload) {
    await this.load(assetId, user, 'read');
    return this.documents.list('asset', assetId);
  }

  async removeDocument(assetId: string, documentId: string, user: JwtPayload) {
    await this.load(assetId, user, 'write');
    return this.documents.remove('asset', assetId, documentId, (by) => by === user.sub || OFFICE_ROLES.includes(user.role), user);
  }

  /** Same rule as the assets module: the holder and the office roles; HR reads for offboarding. */
  private async load(assetId: string, user: JwtPayload, mode: 'read' | 'write') {
    const asset = await this.prisma.company_assets.findFirst({ where: { id: assetId, deleted_at: null }, select: { id: true, owner_id: true, label: true, asset_type: true, notes: true, created_at: true } });
    if (!asset) throw new NotFoundException('Asset not found');
    const office = OFFICE_ROLES.includes(user.role);
    const ok = office || asset.owner_id === user.sub || (mode === 'read' && user.role === role_enum.HR);
    if (!ok) throw new ForbiddenException(mode === 'read' ? 'Not authorized to view this asset' : 'Only the holder, an EA, a PA or the MD can change this asset');
    return asset;
  }

  private async lifecycle(assetId: string) {
    const row = await this.prisma.asset_lifecycle.findUnique({ where: { asset_id: assetId } });
    if (!row) throw new BadRequestException('Register this asset first');
    return row;
  }

  private async assertDepartment(id: string) {
    const d = await this.prisma.departments.findFirst({ where: { id, is_active: true }, select: { id: true } });
    if (!d) throw new BadRequestException('That department does not exist');
  }

  private assertDates(purchase?: string, warranty?: string) {
    if (purchase && warranty && new Date(warranty) < new Date(purchase)) throw new BadRequestException('The warranty ends before the purchase date');
  }
}
