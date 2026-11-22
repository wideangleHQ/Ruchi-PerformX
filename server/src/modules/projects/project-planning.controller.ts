import {
  Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post,
  UploadedFile as Upload, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { role_enum } from '@prisma/client';
import { JwtAuthGuard } from '../../common/gaurds/jwt-auth.guard';
import { RolesGuard } from '../../common/gaurds/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { UploadedFile } from '../../common/types/uploaded-file.type';
import {
  BudgetLineDto, ProjectDocumentDto, ResourceDto, RiskDto, UpdateBudgetLineDto, UpdateResourceDto, UpdateRiskDto,
} from './dto/project-planning.dto';
import { ProjectPlanningService } from './project-planning.service';

// Coarse gate only. Team membership, lead rights and who may release money are
// decided in the service; ADMIN is left out because planning holds budget.
const PLANNING_ROLES: role_enum[] = [
  role_enum.MD, role_enum.EA, role_enum.PA, role_enum.DEPARTMENT_CONTROLLER,
  role_enum.PURCHASE_HEAD, role_enum.HOD, role_enum.EMPLOYEE, role_enum.HR,
];

/** Budget, resources, risks and documents for one project, under `projects/:id/planning`. */
@Controller('projects/:id/planning')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...PLANNING_ROLES)
export class ProjectPlanningController {
  constructor(private readonly service: ProjectPlanningService) {}

  @Get()
  overview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload) {
    return this.service.overview(id, user);
  }

  @Post('budget')
  addLine(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BudgetLineDto, @CurrentUser() user: JwtPayload) {
    return this.service.addLine(id, dto, user);
  }

  @Patch('budget/:lineId')
  updateLine(@Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string, @Body() dto: UpdateBudgetLineDto, @CurrentUser() user: JwtPayload) {
    return this.service.updateLine(id, lineId, dto, user);
  }

  @Delete('budget/:lineId')
  removeLine(@Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string, @CurrentUser() user: JwtPayload) {
    return this.service.removeLine(id, lineId, user);
  }

  @Post('resources')
  addResource(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResourceDto, @CurrentUser() user: JwtPayload) {
    return this.service.addResource(id, dto, user);
  }

  @Patch('resources/:resourceId')
  updateResource(@Param('id', ParseUUIDPipe) id: string, @Param('resourceId', ParseUUIDPipe) resourceId: string, @Body() dto: UpdateResourceDto, @CurrentUser() user: JwtPayload) {
    return this.service.updateResource(id, resourceId, dto, user);
  }

  @Delete('resources/:resourceId')
  removeResource(@Param('id', ParseUUIDPipe) id: string, @Param('resourceId', ParseUUIDPipe) resourceId: string, @CurrentUser() user: JwtPayload) {
    return this.service.removeResource(id, resourceId, user);
  }

  @Post('risks')
  addRisk(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RiskDto, @CurrentUser() user: JwtPayload) {
    return this.service.addRisk(id, dto, user);
  }

  @Patch('risks/:riskId')
  updateRisk(@Param('id', ParseUUIDPipe) id: string, @Param('riskId', ParseUUIDPipe) riskId: string, @Body() dto: UpdateRiskDto, @CurrentUser() user: JwtPayload) {
    return this.service.updateRisk(id, riskId, dto, user);
  }

  @Get('documents')
  documents(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload) {
    return this.service.listDocuments(id, user);
  }

  /** multipart/form-data: `file`, `kind` (PLAN, CONTRACT, REPORT, REFERENCE, OTHER) and an optional `note`. */
  @Post('documents')
  @UseInterceptors(FileInterceptor('file'))
  addDocument(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProjectDocumentDto, @Upload() file: UploadedFile | undefined, @CurrentUser() user: JwtPayload) {
    return this.service.addDocument(id, file, dto.kind, dto.note, user);
  }

  @Delete('documents/:documentId')
  removeDocument(@Param('id', ParseUUIDPipe) id: string, @Param('documentId', ParseUUIDPipe) documentId: string, @CurrentUser() user: JwtPayload) {
    return this.service.removeDocument(id, documentId, user);
  }
}
