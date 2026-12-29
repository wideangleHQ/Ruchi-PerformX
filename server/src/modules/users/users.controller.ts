// src/modules/users/users.controller.ts

import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  ParseUUIDPipe,
  Body,
  UseGuards,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { AdminResetPasswordDto } from './dto/admin-reset-password.dto';
import { PASSWORD_RESET_ROLES } from './password-reset.policy';
import { JwtAuthGuard } from '../../common/gaurds/jwt-auth.guard';
import { RolesGuard } from '../../common/gaurds/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { role_enum } from '@prisma/client';

@Controller('users')
@UseGuards(JwtAuthGuard, RolesGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  // ─── ROLE CONSTRAINT CHECKS ──────────────────────────────────────────────────

  @Get('check-md')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.ADMIN)
  async checkMd() {
    const exists = await this.usersService.checkMdExists();
    return { exists };
  }

  @Get('check-hod/:departmentId')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.ADMIN)
  async checkHod(@Param('departmentId') departmentId: string) {
    const exists = await this.usersService.checkHodExists(departmentId);
    return { exists };
  }

  // ─── CRUD ─────────────────────────────────────────────────────────────────────

  // HR is here for offboarding: the assets handover screen needs the directory
  // to pick a leaver and a new owner per asset. Every other internal role
  // already had it, so this widens nothing that was closed.
  @Get()
  @Roles(role_enum.MD, role_enum.ADMIN, role_enum.HOD, role_enum.EA, role_enum.PA, role_enum.PURCHASE_HEAD, role_enum.EMPLOYEE, role_enum.HR)
  async findAll(
    @CurrentUser() user: JwtPayload,
    @Query('active') active?: string,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('department_id', new ParseUUIDPipe({ optional: true })) departmentId?: string,
  ) {
    const cap = Math.min(Math.max(Number(limit) || 0, 0), 50);
    return this.usersService.findAll(user, active === 'true', q, cap || undefined, departmentId);
  }

  @Get('assignable')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.EA, role_enum.PA, role_enum.DEPARTMENT_CONTROLLER, role_enum.PURCHASE_HEAD)
  findAssignable(
    @CurrentUser() user: JwtPayload,
    @Query('departmentId') departmentId?: string,
    @Query('role') role?: role_enum,
  ) {
    return this.usersService.findAssignable(user, departmentId, role);
  }

  @Get('department/:departmentId')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.ADMIN, role_enum.EA, role_enum.PA, role_enum.PURCHASE_HEAD)
  findByDepartment(@Param('departmentId') departmentId: string, @CurrentUser() user: JwtPayload) {
    return this.usersService.findByDepartment(departmentId, user);
  }

  // Both literal routes below sit above `@Get(':id')` because Nest matches in
  // declaration order. Underneath it they were shadowed: "pending" and
  // "password-reset-requests" were read as user ids and 404'd, which is why the
  // approval queue looked unbuilt rather than unreachable.
  @Get('pending')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.EA, role_enum.PA)
  findPending(@CurrentUser() user: JwtPayload) {
    return this.usersService.findPending(user);
  }

  @Get('password-reset-requests')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.EA, role_enum.PA)
  findPasswordResetRequests(@CurrentUser() user: JwtPayload) {
    return this.usersService.findPasswordResetRequests(user);
  }

  @Get(':id')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.ADMIN, role_enum.EA, role_enum.PA, role_enum.PURCHASE_HEAD)
  findOne(@Param('id') id: string) {
    return this.usersService.findOne(id);
  }

  @Post()
  @Roles(role_enum.ADMIN)
  create(@Body() dto: CreateUserDto, @CurrentUser() user: JwtPayload) {
    return this.usersService.create(dto, user);
  }

  @Patch(':id')
  @Roles(role_enum.ADMIN)
  update(@Param('id') id: string, @Body() dto: UpdateUserDto, @CurrentUser() user: JwtPayload) {
    return this.usersService.update(id, dto, user);
  }

  @Delete(':id')
  @Roles(role_enum.ADMIN)
  remove(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.usersService.remove(id, user);
  }

  // ─── APPROVAL WORKFLOW ────────────────────────────────────────────────────────

  @Patch(':id/approve')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.EA, role_enum.PA)
  approve(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.usersService.approve(id, user);
  }

  @Patch(':id/reject')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.EA, role_enum.PA)
  reject(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.usersService.reject(id, user);
  }

  // ─── PASSWORD RESET WORKFLOW ──────────────────────────────────────────────────

  @Patch(':id/reset-password')
  @Roles(role_enum.MD, role_enum.HOD, role_enum.EA, role_enum.PA, role_enum.ADMIN)
  resetPassword(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.usersService.resetPassword(id, user);
  }

  /** The directory's Change Password action. ADMIN keeps the access it already had here. */
  @Patch(':id/admin-reset-password')
  @Roles(...PASSWORD_RESET_ROLES, role_enum.ADMIN)
  adminResetPassword(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminResetPasswordDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.usersService.adminResetPassword(id, dto, user);
  }
}
