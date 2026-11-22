import {
  Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query,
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
import { AssetLifecycleService } from './asset-lifecycle.service';
import {
  AssetDocumentDto, AssetRequestDto, DecideAssetRequestDto, FinishMaintenanceDto, LifecycleListQuery,
  RegisterLifecycleDto, StartMaintenanceDto, UpdateLifecycleDto,
} from './dto/asset-lifecycle.dto';

// Same role list as AssetsController: every internal role but the vendor. Who
// holds or may approve a given asset is decided in the service.
const INTERNAL_ROLES: role_enum[] = [
  role_enum.MD, role_enum.EA, role_enum.PA, role_enum.HOD, role_enum.EMPLOYEE, role_enum.ADMIN,
  role_enum.HR, role_enum.DEPARTMENT_CONTROLLER, role_enum.PURCHASE_HEAD,
];

/**
 * Lifecycle routes. Registered before AssetsController so the literal
 * `lifecycle` segment is not read as an asset id by its `:id` route.
 */
@Controller('assets')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...INTERNAL_ROLES)
export class AssetLifecycleController {
  constructor(private readonly service: AssetLifecycleService) {}

  @Get('lifecycle')
  list(@Query() query: LifecycleListQuery, @CurrentUser() user: JwtPayload) {
    return this.service.list(query, user);
  }

  @Get('lifecycle/requests/pending')
  pending(@CurrentUser() user: JwtPayload) {
    return this.service.pending(user);
  }

  @Get(':id/lifecycle')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload) {
    return this.service.get(id, user);
  }

  @Post(':id/lifecycle')
  register(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RegisterLifecycleDto, @CurrentUser() user: JwtPayload) {
    return this.service.register(id, dto, user);
  }

  @Patch(':id/lifecycle')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLifecycleDto, @CurrentUser() user: JwtPayload) {
    return this.service.update(id, dto, user);
  }

  @Post(':id/lifecycle/maintenance/start')
  startMaintenance(@Param('id', ParseUUIDPipe) id: string, @Body() dto: StartMaintenanceDto, @CurrentUser() user: JwtPayload) {
    return this.service.startMaintenance(id, dto, user);
  }

  @Post(':id/lifecycle/maintenance/finish')
  finishMaintenance(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FinishMaintenanceDto, @CurrentUser() user: JwtPayload) {
    return this.service.finishMaintenance(id, dto, user);
  }

  @Post(':id/lifecycle/requests')
  request(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssetRequestDto, @CurrentUser() user: JwtPayload) {
    return this.service.request(id, dto, user);
  }

  @Post(':id/lifecycle/requests/:requestId/decision')
  decide(@Param('id', ParseUUIDPipe) id: string, @Param('requestId', ParseUUIDPipe) requestId: string, @Body() dto: DecideAssetRequestDto, @CurrentUser() user: JwtPayload) {
    return this.service.decide(id, requestId, dto, user);
  }

  @Get(':id/lifecycle/documents')
  documents(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload) {
    return this.service.listDocuments(id, user);
  }

  /** multipart/form-data: `file`, `kind` (INVOICE, WARRANTY, MANUAL, SERVICE_RECORD, DISPOSAL, OTHER) and an optional `note`. */
  @Post(':id/lifecycle/documents')
  @UseInterceptors(FileInterceptor('file'))
  addDocument(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssetDocumentDto, @Upload() file: UploadedFile | undefined, @CurrentUser() user: JwtPayload) {
    return this.service.addDocument(id, file, dto.kind, dto.note, user);
  }

  @Delete(':id/lifecycle/documents/:documentId')
  removeDocument(@Param('id', ParseUUIDPipe) id: string, @Param('documentId', ParseUUIDPipe) documentId: string, @CurrentUser() user: JwtPayload) {
    return this.service.removeDocument(id, documentId, user);
  }
}
