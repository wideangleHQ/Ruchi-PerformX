import {
  Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, UploadedFile as Upload, UseGuards, UseInterceptors,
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
  CreateExperimentDto, ExperimentDocumentDto, ExperimentListQueryDto, ExperimentMembersDto, ExperimentUpdateDto,
  MoveStageDto, ReviewExperimentDto, UpdateExperimentDto,
} from './dto/experiment.dto';
import { RndExperimentsService } from './rnd-experiments.service';

/**
 * Same role list as the rest of R&D: the route is open to every internal role
 * and the service answers 404 to anyone who is neither oversight nor on the
 * team for that experiment. Narrowing `@Roles` would hide the module from
 * people the MD has invited. ADMIN is not a business reader here, so it is not
 * listed.
 */
const READERS = [
  role_enum.MD, role_enum.EA, role_enum.PA, role_enum.DEPARTMENT_CONTROLLER, role_enum.PURCHASE_HEAD,
  role_enum.HOD, role_enum.EMPLOYEE, role_enum.HR,
];

@Controller('rnd/experiments')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...READERS)
export class RndExperimentsController {
  constructor(private readonly service: RndExperimentsService) {}

  @Get()
  list(@Query() query: ExperimentListQueryDto, @CurrentUser() user: JwtPayload) {
    return this.service.list(query, user);
  }

  @Post()
  create(@Body() dto: CreateExperimentDto, @CurrentUser() user: JwtPayload) {
    return this.service.create(dto, user);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload) {
    return this.service.get(id, user);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateExperimentDto, @CurrentUser() user: JwtPayload) {
    return this.service.update(id, dto, user);
  }

  @Post(':id/stage')
  stage(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MoveStageDto, @CurrentUser() user: JwtPayload) {
    return this.service.moveStage(id, dto, user);
  }

  @Post(':id/updates')
  addUpdate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ExperimentUpdateDto, @CurrentUser() user: JwtPayload) {
    return this.service.addUpdate(id, dto.note, user);
  }

  @Put(':id/members')
  members(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ExperimentMembersDto, @CurrentUser() user: JwtPayload) {
    return this.service.setMembers(id, dto.memberIds, user);
  }

  @Post(':id/submit')
  submit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload) {
    return this.service.submit(id, user);
  }

  @Post(':id/review')
  review(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewExperimentDto, @CurrentUser() user: JwtPayload) {
    return this.service.review(id, dto, user);
  }

  @Get(':id/documents')
  documents(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: JwtPayload) {
    return this.service.listDocuments(id, user);
  }

  /** multipart/form-data: `file`, `kind` (REPORT, DATA, PROTOCOL, REFERENCE, OTHER), optional `note`. */
  @Post(':id/documents')
  @UseInterceptors(FileInterceptor('file'))
  addDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExperimentDocumentDto,
    @Upload() file: UploadedFile | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.addDocument(id, file, dto.kind, dto.note, user);
  }

  @Delete(':id/documents/:documentId')
  removeDocument(@Param('id', ParseUUIDPipe) id: string, @Param('documentId', ParseUUIDPipe) documentId: string, @CurrentUser() user: JwtPayload) {
    return this.service.removeDocument(id, documentId, user);
  }
}
