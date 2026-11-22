import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UploadedFile as UploadedReceipt,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { role_enum } from '@prisma/client';
import { JwtAuthGuard } from '../../common/gaurds/jwt-auth.guard';
import { RolesGuard } from '../../common/gaurds/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { UploadedFile } from '../../common/types/uploaded-file.type';
import { EventsService } from './events.service';
import { AddCoordinatorDto } from './dto/add-coordinator.dto';
import { CreateEventDto } from './dto/create-event.dto';
import { CreateExpenseDto } from './dto/create-expense.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import { UpdateExpenseDto } from './dto/update-expense.dto';
import { EventPlanService } from './event-plan.service';
import {
  DecideEventPlanDto,
  EventBudgetLineDto,
  EventDocumentDto,
  SubmitEventPlanDto,
  UpdateEventBudgetLineDto,
  UpdateEventPlanDto,
} from './dto/event-plan.dto';

// Every role except VENDOR. Events are internal, and an empty @Roles list means
// any authenticated user, which includes a vendor holding a portal token.
const INTERNAL_ROLES: role_enum[] = [
  role_enum.MD,
  role_enum.HOD,
  role_enum.EMPLOYEE,
  role_enum.ADMIN,
  role_enum.HR,
  role_enum.EA,
  role_enum.PA,
  role_enum.DEPARTMENT_CONTROLLER,
  role_enum.PURCHASE_HEAD,
];

/**
 * Coarse gate only. Which of these people may edit an event, change its
 * coordinators, or touch an expense is decided in the service, because it
 * depends on the row rather than the role.
 */
@Controller('events')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EventsController {
  constructor(
    private readonly service: EventsService,
    private readonly plans: EventPlanService,
  ) {}

  @Get()
  @Roles(...INTERNAL_ROLES)
  findAll() {
    return this.service.findAll();
  }

  @Post()
  @Roles(...INTERNAL_ROLES)
  create(@Body() dto: CreateEventDto, @CurrentUser() user: JwtPayload) {
    return this.service.create(dto, user);
  }

  @Get(':id')
  @Roles(...INTERNAL_ROLES)
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Patch(':id')
  @Roles(...INTERNAL_ROLES)
  update(@Param('id') id: string, @Body() dto: UpdateEventDto, @CurrentUser() user: JwtPayload) {
    return this.service.update(id, dto, user);
  }

  @Delete(':id')
  @Roles(...INTERNAL_ROLES)
  remove(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.service.remove(id, user);
  }

  @Post(':id/coordinators')
  @Roles(...INTERNAL_ROLES)
  addCoordinator(
    @Param('id') id: string,
    @Body() dto: AddCoordinatorDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.addCoordinator(id, dto, user);
  }

  @Delete(':id/coordinators/:userId')
  @Roles(...INTERNAL_ROLES)
  removeCoordinator(
    @Param('id') id: string,
    @Param('userId') userId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.removeCoordinator(id, userId, user);
  }

  @Get(':id/budget-report')
  @Roles(...INTERNAL_ROLES)
  budgetReport(@Param('id') id: string) {
    return this.service.budgetReport(id);
  }

  @Get(':id/expenses')
  @Roles(...INTERNAL_ROLES)
  findExpenses(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.service.findExpenses(id, user);
  }

  /** multipart/form-data: `item`, `amount`, and an optional `receipt` file. */
  @Post(':id/expenses')
  @Roles(...INTERNAL_ROLES)
  @UseInterceptors(FileInterceptor('receipt'))
  createExpense(
    @Param('id') id: string,
    @Body() dto: CreateExpenseDto,
    @UploadedReceipt() receipt: UploadedFile | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.createExpense(id, dto, user, receipt);
  }

  @Patch(':id/expenses/:expenseId')
  @Roles(...INTERNAL_ROLES)
  updateExpense(
    @Param('id') id: string,
    @Param('expenseId') expenseId: string,
    @Body() dto: UpdateExpenseDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.updateExpense(id, expenseId, dto, user);
  }

  @Delete(':id/expenses/:expenseId')
  @Roles(...INTERNAL_ROLES)
  removeExpense(
    @Param('id') id: string,
    @Param('expenseId') expenseId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.removeExpense(id, expenseId, user);
  }

  // ---- budget plan and approval. The MD decides; everything else is the creator, a coordinator or the MD.

  @Get(':id/plan')
  @Roles(...INTERNAL_ROLES)
  plan(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.plans.get(id, user);
  }

  @Post(':id/plan')
  @Roles(...INTERNAL_ROLES)
  startPlan(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.plans.start(id, user);
  }

  @Patch(':id/plan')
  @Roles(...INTERNAL_ROLES)
  updatePlan(@Param('id') id: string, @Body() dto: UpdateEventPlanDto, @CurrentUser() user: JwtPayload) {
    return this.plans.update(id, dto, user);
  }

  @Post(':id/plan/lines')
  @Roles(...INTERNAL_ROLES)
  addLine(@Param('id') id: string, @Body() dto: EventBudgetLineDto, @CurrentUser() user: JwtPayload) {
    return this.plans.addLine(id, dto, user);
  }

  @Patch(':id/plan/lines/:lineId')
  @Roles(...INTERNAL_ROLES)
  updateLine(@Param('id') id: string, @Param('lineId') lineId: string, @Body() dto: UpdateEventBudgetLineDto, @CurrentUser() user: JwtPayload) {
    return this.plans.updateLine(id, lineId, dto, user);
  }

  @Delete(':id/plan/lines/:lineId')
  @Roles(...INTERNAL_ROLES)
  removeLine(@Param('id') id: string, @Param('lineId') lineId: string, @CurrentUser() user: JwtPayload) {
    return this.plans.removeLine(id, lineId, user);
  }

  @Post(':id/plan/submit')
  @Roles(...INTERNAL_ROLES)
  submit(@Param('id') id: string, @Body() dto: SubmitEventPlanDto, @CurrentUser() user: JwtPayload) {
    return this.plans.submit(id, dto, user);
  }

  @Post(':id/plan/decision')
  @Roles(role_enum.MD)
  decide(@Param('id') id: string, @Body() dto: DecideEventPlanDto, @CurrentUser() user: JwtPayload) {
    return this.plans.decide(id, dto, user);
  }

  // ---- bills, quotations and other supporting files

  @Get(':id/documents')
  @Roles(...INTERNAL_ROLES)
  documents(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.plans.listDocuments(id, user);
  }

  /** multipart/form-data: `file`, `kind` (BILL, QUOTATION, PROPOSAL, OTHER) and an optional `note`. */
  @Post(':id/documents')
  @Roles(...INTERNAL_ROLES)
  @UseInterceptors(FileInterceptor('file'))
  addDocument(
    @Param('id') id: string,
    @Body() dto: EventDocumentDto,
    @UploadedReceipt() file: UploadedFile | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.plans.addDocument(id, file, dto.kind, dto.note, user);
  }

  @Delete(':id/documents/:documentId')
  @Roles(...INTERNAL_ROLES)
  removeDocument(@Param('id') id: string, @Param('documentId') documentId: string, @CurrentUser() user: JwtPayload) {
    return this.plans.removeDocument(id, documentId, user);
  }
}
