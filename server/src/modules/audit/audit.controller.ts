import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { JwtAuthGuard } from '../../common/gaurds/jwt-auth.guard';
import { RolesGuard } from '../../common/gaurds/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { AuditService } from './audit.service';
import { AuditQueryDto } from './dto/audit-query.dto';

/**
 * Read-only. There is no route that edits or deletes an audit row, and there is
 * deliberately no ADMIN here: the audit trail is not a way round the business
 * data permissions ADMIN does not have.
 */
@Controller('audit')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(role_enum.MD, role_enum.EA, role_enum.PA, role_enum.HOD, role_enum.EMPLOYEE)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  search(@Query() query: AuditQueryDto, @CurrentUser() user: JwtPayload) {
    return this.audit.search(query, user);
  }

  @Get('actions')
  actions(@CurrentUser() user: JwtPayload) {
    return this.audit.actions(user);
  }
}
