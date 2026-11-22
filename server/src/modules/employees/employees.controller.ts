import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { JwtAuthGuard } from '../../common/gaurds/jwt-auth.guard';
import { RolesGuard } from '../../common/gaurds/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { EmployeesService } from './employees.service';
import { EmployeeListQueryDto, EmployeeProfileQueryDto } from './dto/employee-query.dto';

/** Who may browse the directory. ADMIN is deliberately not here. */
const DIRECTORY_ROLES = [role_enum.MD, role_enum.EA, role_enum.PA, role_enum.HOD];

/** Everyone on the payroll may open their own profile. VENDOR is not on it. */
const STAFF_ROLES = [
  ...DIRECTORY_ROLES,
  role_enum.EMPLOYEE,
  role_enum.DEPARTMENT_CONTROLLER,
  role_enum.PURCHASE_HEAD,
  role_enum.ADMIN,
  role_enum.HR,
];

@Controller('employees')
@UseGuards(JwtAuthGuard, RolesGuard)
export class EmployeesController {
  constructor(private readonly employees: EmployeesService) {}

  /** Headline numbers for the caller's scope. */
  @Get('summary')
  @Roles(...DIRECTORY_ROLES)
  summary(@CurrentUser() user: JwtPayload) {
    return this.employees.summary(user);
  }

  /** The directory, filtered, sorted and paged on the server, inside the caller's scope. */
  @Get()
  @Roles(...DIRECTORY_ROLES)
  list(@Query() query: EmployeeListQueryDto, @CurrentUser() user: JwtPayload) {
    return this.employees.list(query, user);
  }

  /** The caller's own profile. Declared before `:id` so `me` is not read as an id. */
  @Get('me')
  @Roles(...STAFF_ROLES)
  mine(@Query() query: EmployeeProfileQueryDto, @CurrentUser() user: JwtPayload) {
    return this.employees.profile(user.sub, query, user);
  }

  /** One employee's profile. Directory roles inside their scope, or the caller's own id. */
  @Get(':id')
  @Roles(...STAFF_ROLES)
  profile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: EmployeeProfileQueryDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.employees.profile(id, query, user);
  }
}
