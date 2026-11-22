import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, projects } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { writeAudit } from '../../common/helpers/audit.helper';
import { attachUsers } from '../../common/helpers/user-lookup.helper';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { UploadedFile } from '../../common/types/uploaded-file.type';
import { DocumentsService } from '../documents/documents.service';
import { OVERSIGHT_ROLES } from '../rnd/rnd-visibility';
import {
  BudgetLineDto, ResourceDto, RiskDto, UpdateBudgetLineDto, UpdateResourceDto, UpdateRiskDto,
} from './dto/project-planning.dto';
import { CLOSED_STATES, budgetLineProblem, budgetTotals, resourceProblem } from './project-planning-rules';
import { ProjectsService } from './projects.service';

const day = (v?: string) => (v ? new Date(`${v.slice(0, 10)}T00:00:00.000Z`) : null);
const D = (v: string | Prisma.Decimal) => new Prisma.Decimal(v);

/**
 * Budget, resources, risks and files for a project, hung off the project
 * record itself. Everything here is keyed by `project_id`, so planning never
 * exists without a project and a project's numbers cannot drift from another
 * table's.
 *
 * Reading is for the project's members and the oversight roles (MD, EA, PA):
 * projects are readable company wide, but money and blockers are not for
 * everyone. The lead and co-lead plan; only the oversight roles release money
 * and record spend, because that is a decision about the company's budget and
 * not about the project.
 */
@Injectable()
export class ProjectPlanningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
    private readonly documents: DocumentsService,
  ) {}

  private isOversight = (user: JwtPayload) => OVERSIGHT_ROLES.includes(user.role);

  /** Budget, resources, risks and files for one project, with planned against allocated and spent. */
  async overview(projectId: string, user: JwtPayload) {
    const project = await this.canRead(projectId, user);
    const [lines, resources, risks, docs] = await Promise.all([
      this.prisma.project_budget_lines.findMany({ where: { project_id: projectId }, orderBy: { created_at: 'asc' } }),
      this.prisma.project_resources.findMany({ where: { project_id: projectId }, orderBy: { created_at: 'asc' } }),
      this.prisma.project_risks.findMany({ where: { project_id: projectId }, orderBy: [{ status: 'asc' }, { created_at: 'desc' }] }),
      this.documents.list('project', projectId),
    ]);
    const money = (d: Prisma.Decimal) => d.toFixed(2);
    return {
      project: { id: project.id, title: project.title, status: project.status },
      locked: (CLOSED_STATES as readonly string[]).includes(project.status),
      budget: {
        lines: lines.map((l) => ({ ...l, planned_amount: money(l.planned_amount), allocated_amount: money(l.allocated_amount), spent_amount: money(l.spent_amount) })),
        totals: budgetTotals(lines),
      },
      resources: {
        items: await attachUsers(this.prisma, resources.map((r) => ({ ...r, planned_qty: r.planned_qty.toString(), allocated_qty: r.allocated_qty.toString() })), ['user_id']),
        short: resources.filter((r) => r.allocated_qty.lessThan(r.planned_qty)).length,
      },
      risks: {
        items: await attachUsers(this.prisma, risks, ['owner_id']),
        open: risks.filter((r) => r.status === 'OPEN' || r.status === 'MITIGATING').length,
        blockers_open: risks.filter((r) => r.kind === 'BLOCKER' && (r.status === 'OPEN' || r.status === 'MITIGATING')).length,
      },
      documents: docs,
      permissions: { plan: await this.canPlan(projectId, user), release_money: this.isOversight(user) },
    };
  }

  // --------------------------------------------------------------- budget

  async addLine(projectId: string, dto: BudgetLineDto, user: JwtPayload) {
    await this.mayPlan(projectId, user);
    const planned = D(dto.plannedAmount);
    const problem = budgetLineProblem(planned, D('0'), D('0'));
    if (problem) throw new BadRequestException(problem);
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.project_budget_lines.create({ data: { project_id: projectId, category: dto.category.trim(), description: dto.description.trim(), planned_amount: planned, created_by_id: user.sub } });
      await writeAudit(tx, { userId: user.sub, action: 'PROJECT_BUDGET_LINE_ADDED', entity: 'projects', entityId: projectId, after: { line: row.id, category: row.category, planned: planned.toFixed(2) }, description: `${row.category}: ${row.description}` });
    });
    return this.overview(projectId, user);
  }

  /**
   * Change a budget line. The lead edits the plan; releasing (`allocatedAmount`)
   * and recording what was used (`spentAmount`) are the oversight roles. The
   * three amounts have to stay in order, planned then allocated then spent.
   */
  async updateLine(projectId: string, lineId: string, dto: UpdateBudgetLineDto, user: JwtPayload) {
    await this.mayPlan(projectId, user);
    const moneyMove = dto.allocatedAmount !== undefined || dto.spentAmount !== undefined;
    if (moneyMove && !this.isOversight(user)) throw new ForbiddenException('Only the MD, EA or PA releases or records project money');
    const line = await this.prisma.project_budget_lines.findFirst({ where: { id: lineId, project_id: projectId } });
    if (!line) throw new NotFoundException('Budget line not found');
    const planned = dto.plannedAmount !== undefined ? D(dto.plannedAmount) : line.planned_amount;
    const allocated = dto.allocatedAmount !== undefined ? D(dto.allocatedAmount) : line.allocated_amount;
    const spent = dto.spentAmount !== undefined ? D(dto.spentAmount) : line.spent_amount;
    const problem = budgetLineProblem(planned, allocated, spent);
    if (problem) throw new BadRequestException(problem);

    await this.prisma.$transaction(async (tx) => {
      await tx.project_budget_lines.update({
        where: { id: lineId },
        data: {
          ...(dto.category !== undefined && { category: dto.category.trim() }),
          ...(dto.description !== undefined && { description: dto.description.trim() }),
          planned_amount: planned,
          allocated_amount: allocated,
          spent_amount: spent,
          updated_at: new Date(),
        },
      });
      await writeAudit(tx, {
        userId: user.sub,
        action: moneyMove ? 'PROJECT_BUDGET_MONEY_CHANGED' : 'PROJECT_BUDGET_LINE_CHANGED',
        entity: 'projects',
        entityId: projectId,
        before: { line: lineId, planned: line.planned_amount.toFixed(2), allocated: line.allocated_amount.toFixed(2), spent: line.spent_amount.toFixed(2) },
        after: { line: lineId, planned: planned.toFixed(2), allocated: allocated.toFixed(2), spent: spent.toFixed(2) },
      });
    });
    return this.overview(projectId, user);
  }

  async removeLine(projectId: string, lineId: string, user: JwtPayload) {
    await this.mayPlan(projectId, user);
    const line = await this.prisma.project_budget_lines.findFirst({ where: { id: lineId, project_id: projectId } });
    if (!line) throw new NotFoundException('Budget line not found');
    if (line.allocated_amount.greaterThan(0) || line.spent_amount.greaterThan(0)) {
      throw new BadRequestException('A line with money released or spent cannot be removed');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.project_budget_lines.delete({ where: { id: lineId } });
      await writeAudit(tx, { userId: user.sub, action: 'PROJECT_BUDGET_LINE_REMOVED', entity: 'projects', entityId: projectId, before: { line: lineId, category: line.category, planned: line.planned_amount.toFixed(2) } });
    });
    return this.overview(projectId, user);
  }

  // ------------------------------------------------------------ resources

  async addResource(projectId: string, dto: ResourceDto, user: JwtPayload) {
    await this.mayPlan(projectId, user);
    const planned = D(dto.plannedQty);
    const problem = resourceProblem(planned, D('0'));
    if (problem) throw new BadRequestException(problem);
    if (dto.kind === 'PERSON' && !dto.userId) throw new BadRequestException('Choose the person this resource is');
    if (dto.userId) await this.assertUser(dto.userId);
    this.assertDates(day(dto.neededFrom), day(dto.neededTo));
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.project_resources.create({
        data: { project_id: projectId, kind: dto.kind, name: dto.name.trim(), user_id: dto.userId ?? null, unit: dto.unit?.trim() || 'units', planned_qty: planned, needed_from: day(dto.neededFrom), needed_to: day(dto.neededTo), notes: dto.notes?.trim() || null, created_by_id: user.sub },
      });
      await writeAudit(tx, { userId: user.sub, action: 'PROJECT_RESOURCE_ADDED', entity: 'projects', entityId: projectId, after: { resource: row.id, kind: row.kind, name: row.name, planned: planned.toString() } });
    });
    return this.overview(projectId, user);
  }

  /** The lead changes what is needed; allocating (`allocatedQty`) is the oversight roles. */
  async updateResource(projectId: string, resourceId: string, dto: UpdateResourceDto, user: JwtPayload) {
    await this.mayPlan(projectId, user);
    if (dto.allocatedQty !== undefined && !this.isOversight(user)) throw new ForbiddenException('Only the MD, EA or PA allocates project resources');
    const row = await this.prisma.project_resources.findFirst({ where: { id: resourceId, project_id: projectId } });
    if (!row) throw new NotFoundException('Resource not found');
    const planned = dto.plannedQty !== undefined ? D(dto.plannedQty) : row.planned_qty;
    const allocated = dto.allocatedQty !== undefined ? D(dto.allocatedQty) : row.allocated_qty;
    const problem = resourceProblem(planned, allocated);
    if (problem) throw new BadRequestException(problem);
    this.assertDates(dto.neededFrom !== undefined ? day(dto.neededFrom) : row.needed_from, dto.neededTo !== undefined ? day(dto.neededTo) : row.needed_to);
    await this.prisma.$transaction(async (tx) => {
      await tx.project_resources.update({
        where: { id: resourceId },
        data: {
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          planned_qty: planned,
          allocated_qty: allocated,
          ...(dto.neededFrom !== undefined && { needed_from: day(dto.neededFrom) }),
          ...(dto.neededTo !== undefined && { needed_to: day(dto.neededTo) }),
          ...(dto.notes !== undefined && { notes: dto.notes.trim() || null }),
          updated_at: new Date(),
        },
      });
      await writeAudit(tx, { userId: user.sub, action: dto.allocatedQty !== undefined ? 'PROJECT_RESOURCE_ALLOCATED' : 'PROJECT_RESOURCE_CHANGED', entity: 'projects', entityId: projectId, before: { resource: resourceId, planned: row.planned_qty.toString(), allocated: row.allocated_qty.toString() }, after: { resource: resourceId, planned: planned.toString(), allocated: allocated.toString() } });
    });
    return this.overview(projectId, user);
  }

  async removeResource(projectId: string, resourceId: string, user: JwtPayload) {
    await this.mayPlan(projectId, user);
    const row = await this.prisma.project_resources.findFirst({ where: { id: resourceId, project_id: projectId } });
    if (!row) throw new NotFoundException('Resource not found');
    if (row.allocated_qty.greaterThan(0)) throw new BadRequestException('A resource that has been allocated cannot be removed');
    await this.prisma.$transaction(async (tx) => {
      await tx.project_resources.delete({ where: { id: resourceId } });
      await writeAudit(tx, { userId: user.sub, action: 'PROJECT_RESOURCE_REMOVED', entity: 'projects', entityId: projectId, before: { resource: resourceId, name: row.name } });
    });
    return this.overview(projectId, user);
  }

  // ---------------------------------------------------------------- risks

  /** Any member who can write may raise one. */
  async addRisk(projectId: string, dto: RiskDto, user: JwtPayload) {
    const project = await this.canRead(projectId, user);
    this.assertOpen(project);
    if (!this.isOversight(user)) {
      const member = await this.prisma.project_members.findUnique({ where: { project_id_user_id: { project_id: projectId, user_id: user.sub } } });
      if (member?.role === 'OBSERVER') throw new ForbiddenException('Observers read the project; they do not raise risks');
    }
    if (dto.ownerId) await this.assertUser(dto.ownerId);
    if (dto.kind === 'DEPENDENCY' && dto.dependsOnProjectId) {
      if (dto.dependsOnProjectId === projectId) throw new BadRequestException('A project cannot depend on itself');
      await this.projects.assertVisible(dto.dependsOnProjectId);
    }
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.project_risks.create({
        data: { project_id: projectId, kind: dto.kind, title: dto.title.trim(), description: dto.description?.trim() || null, severity: dto.severity ?? 'MEDIUM', owner_id: dto.ownerId ?? null, mitigation: dto.mitigation?.trim() || null, due_date: day(dto.dueDate), depends_on_project_id: dto.dependsOnProjectId ?? null, created_by_id: user.sub },
      });
      await writeAudit(tx, { userId: user.sub, action: `PROJECT_${dto.kind}_RAISED`, entity: 'projects', entityId: projectId, after: { risk: row.id, title: row.title, severity: row.severity, owner_id: row.owner_id } });
    });
    return this.overview(projectId, user);
  }

  /** The person who raised it, its owner, the lead and co-lead, and oversight. */
  async updateRisk(projectId: string, riskId: string, dto: UpdateRiskDto, user: JwtPayload) {
    const project = await this.canRead(projectId, user);
    this.assertOpen(project);
    const risk = await this.prisma.project_risks.findFirst({ where: { id: riskId, project_id: projectId } });
    if (!risk) throw new NotFoundException('Risk not found');
    if (!(risk.created_by_id === user.sub || risk.owner_id === user.sub || (await this.canPlan(projectId, user)))) {
      throw new ForbiddenException('Only whoever raised it, its owner, or the project leadership can change this');
    }
    if (dto.ownerId) await this.assertUser(dto.ownerId);
    const resolving = dto.status === 'RESOLVED' && risk.status !== 'RESOLVED';
    if (dto.status === 'RESOLVED' && !(dto.mitigation ?? risk.mitigation)?.trim()) throw new BadRequestException('Say how it was resolved before closing it');
    await this.prisma.$transaction(async (tx) => {
      await tx.project_risks.update({
        where: { id: riskId },
        data: {
          ...(dto.title !== undefined && { title: dto.title.trim() }),
          ...(dto.description !== undefined && { description: dto.description.trim() || null }),
          ...(dto.severity !== undefined && { severity: dto.severity }),
          ...(dto.status !== undefined && { status: dto.status }),
          ...(dto.ownerId !== undefined && { owner_id: dto.ownerId }),
          ...(dto.mitigation !== undefined && { mitigation: dto.mitigation.trim() || null }),
          ...(dto.dueDate !== undefined && { due_date: day(dto.dueDate) }),
          ...(resolving && { resolved_at: new Date() }),
          ...(dto.status && dto.status !== 'RESOLVED' && risk.status === 'RESOLVED' && { resolved_at: null }),
          updated_at: new Date(),
        },
      });
      await writeAudit(tx, {
        userId: user.sub,
        action: resolving ? `PROJECT_${risk.kind}_RESOLVED` : `PROJECT_${risk.kind}_CHANGED`,
        entity: 'projects',
        entityId: projectId,
        before: { risk: riskId, status: risk.status, severity: risk.severity, owner_id: risk.owner_id },
        after: { risk: riskId, ...(dto.status !== undefined && { status: dto.status }), ...(dto.severity !== undefined && { severity: dto.severity }), ...(dto.ownerId !== undefined && { owner_id: dto.ownerId }) },
      });
    });
    return this.overview(projectId, user);
  }

  // ------------------------------------------------------------ documents

  async addDocument(projectId: string, file: UploadedFile | undefined, kind: string, note: string | undefined, user: JwtPayload) {
    const project = await this.canRead(projectId, user);
    this.assertOpen(project);
    if (!this.isOversight(user)) {
      const member = await this.prisma.project_members.findUnique({ where: { project_id_user_id: { project_id: projectId, user_id: user.sub } } });
      if (member?.role === 'OBSERVER') throw new ForbiddenException('Observers read the project; they do not upload to it');
    }
    return this.documents.attach('project', projectId, file, kind, note, user);
  }

  async listDocuments(projectId: string, user: JwtPayload) {
    await this.canRead(projectId, user);
    return this.documents.list('project', projectId);
  }

  async removeDocument(projectId: string, documentId: string, user: JwtPayload) {
    await this.canRead(projectId, user);
    const leader = await this.canPlan(projectId, user);
    return this.documents.remove('project', projectId, documentId, (by) => by === user.sub || leader, user);
  }

  // -------------------------------------------------------------- helpers

  /** Members and oversight read planning. Anyone else gets a 403, not a 404: the project itself is visible to all. */
  private async canRead(projectId: string, user: JwtPayload): Promise<projects> {
    const project = await this.projects.assertVisible(projectId);
    if (this.isOversight(user)) return project;
    const member = await this.prisma.project_members.findUnique({ where: { project_id_user_id: { project_id: projectId, user_id: user.sub } } });
    if (!member) throw new ForbiddenException('Budget, resources and risks are for the project team');
    return project;
  }

  private async canPlan(projectId: string, user: JwtPayload) {
    if (this.isOversight(user)) return true;
    const member = await this.prisma.project_members.findUnique({ where: { project_id_user_id: { project_id: projectId, user_id: user.sub } } });
    return member?.role === 'PROJECT_LEAD' || member?.role === 'CO_LEAD';
  }

  private async mayPlan(projectId: string, user: JwtPayload) {
    const project = await this.canRead(projectId, user);
    this.assertOpen(project);
    if (!(await this.canPlan(projectId, user))) throw new ForbiddenException('Only the project Lead, Co-Lead or the oversight team can plan');
  }

  private assertOpen(project: projects) {
    if ((CLOSED_STATES as readonly string[]).includes(project.status)) throw new BadRequestException(`A ${project.status.toLowerCase()} project takes no more planning changes`);
  }

  private async assertUser(id: string) {
    const user = await this.prisma.users.findFirst({ where: { id, deleted_at: null, is_active: true }, select: { id: true } });
    if (!user) throw new BadRequestException('That person does not exist');
  }

  private assertDates(from: Date | null | undefined, to: Date | null | undefined) {
    if (from && to && to < from) throw new BadRequestException('The end date is before the start date');
  }
}
