import { BadRequestException, Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { role_enum } from '@prisma/client';

import { JwtAuthGuard } from '../../common/gaurds/jwt-auth.guard';
import { RolesGuard } from '../../common/gaurds/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { REPORT_TYPES, ReportExportQueryDto, ReportQueryDto, ReportType } from './dto/report-query.dto';
import { ReportsService } from './reports.service';

const asType = (value: string): ReportType => {
  if (!(REPORT_TYPES as readonly string[]).includes(value)) throw new BadRequestException(`Unknown report "${value}"`);
  return value as ReportType;
};

/**
 * Reports for the people who manage others. An EMPLOYEE reads their own
 * profile, not reports; ADMIN is not listed because reports are business data.
 * Scope (department, Digital Marketing, HOD reach) is applied in the service,
 * so a preview, an export and the screen it summarises agree.
 */
@Controller('reports')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(role_enum.MD, role_enum.EA, role_enum.PA, role_enum.HOD)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  catalog(@CurrentUser() user: JwtPayload) {
    return this.reports.catalog(user);
  }

  /** Declared above `:type` so the literal path is not read as a report name. */
  @Get(':type/export')
  async export(
    @Param('type') type: string,
    @Query() query: ReportExportQueryDto,
    @CurrentUser() user: JwtPayload,
    @Res() res: Response,
  ) {
    const file = await this.reports.export(asType(type), query.format, query, user);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.body);
  }

  @Get(':type')
  preview(@Param('type') type: string, @Query() query: ReportQueryDto, @CurrentUser() user: JwtPayload) {
    return this.reports.preview(asType(type), query, user);
  }
}
