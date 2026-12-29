import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { role_enum } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { writeAudit } from '../../common/helpers/audit.helper';
import { DepartmentScopeService } from '../../common/services/department-scope.service';
import { DepartmentQueryHelper } from '../../common/helpers/department-query.helper';

import { NotificationsGateway } from '../notifications/notifications.gateway';
import { AdminResetPasswordDto } from './dto/admin-reset-password.dto';
import { canResetPassword, outranksForReset } from './password-reset.policy';

const USER_SELECT = {
  id: true,
  username: true,
  full_name: true,
  email: true,
  role: true,
  is_active: true,
  pending_approval: true,
  department_id: true,
  departments: { select: { id: true, name: true } },
  hod_departments: {
    include: {
      departments: { select: { name: true } },
    },
  },
  assistant_departments: {
    include: {
      departments: { select: { name: true } },
    },
  },
  can_access_career_hr: true,
  personnel_number: true,
  reporting_to_id: true,
  created_at: true,
};

type SelectedUser = {
  id: string;
  username: string;
  full_name: string;
  email: string;
  role: role_enum;
  is_active: boolean | null;
  pending_approval: boolean | null;
  department_id: string | null;
  departments: { id: string; name: string } | null;
  created_at: Date | null;
};

const ASSISTANT_ROLES: role_enum[] = [role_enum.EA, role_enum.PA, role_enum.DEPARTMENT_CONTROLLER];

@Injectable()
export class UsersService {
  private readonly BCRYPT_ROUNDS = 12;

  constructor(
    private readonly prisma: PrismaService,
    private readonly departmentScopeService: DepartmentScopeService,
    private readonly notificationsGateway: NotificationsGateway,
  ) {}

  // ─── ROLE CONSTRAINT CHECKS ───────────────────────────────────────────────────

  async checkMdExists(): Promise<boolean> {
    const count = await this.prisma.users.count({
      where: {
        role: role_enum.MD,
        deleted_at: null,
        OR: [{ is_active: true }, { pending_approval: true }],
      },
    });
    return count > 0;
  }

  async checkEaExists(): Promise<boolean> {
    const count = await this.prisma.users.count({
      where: {
        role: role_enum.EA,
        deleted_at: null,
        OR: [{ is_active: true }, { pending_approval: true }],
      },
    });
    return count >= 2;
  }

  async checkPaExists(): Promise<boolean> {
    const count = await this.prisma.users.count({
      where: {
        role: role_enum.PA,
        deleted_at: null,
        OR: [{ is_active: true }, { pending_approval: true }],
      },
    });
    return count > 0;
  }

  async checkHodExists(departmentId: string): Promise<boolean> {
    const department = await this.prisma.departments.findUnique({
      where: { id: departmentId },
      select: { name: true },
    });

    if (department?.name === 'Purchase Non Agro') {
      return false;
    }

    const count = await this.prisma.users.count({
      where: {
        role: role_enum.HOD,
        deleted_at: null,
        OR: [{ is_active: true }, { pending_approval: true }],
        hod_departments: { some: { department_id: departmentId } },
      },
    });
    return count > 0;
  }

  private async validateRoleConstraints(role: role_enum, departmentId?: string | null, departmentIds: string[] = []) {
    if (role === role_enum.MD) {
      const mdExists = await this.checkMdExists();
      if (mdExists) {
        throw new ConflictException('Managing Director already exists.');
      }
    }

    if (role === role_enum.EA) {
      const eaExists = await this.checkEaExists();
      if (eaExists) {
        throw new ConflictException('Maximum of 2 Executive Assistants already exist.');
      }
    }

    if (role === role_enum.PA) {
      const paExists = await this.checkPaExists();
      if (paExists) {
        throw new ConflictException('Personal Assistant already exists.');
      }
    }

    if (role === role_enum.HOD) {
      const ids = departmentIds.length ? departmentIds : departmentId ? [departmentId] : [];
      for (const id of ids) {
        const hodExists = await this.checkHodExists(id);
        if (hodExists) {
          throw new ConflictException('HOD already exists for this department.');
        }
      }
    }

    if (role === role_enum.EMPLOYEE && !departmentId) {
      throw new BadRequestException('Employee must be assigned exactly one department');
    }
  }

  /**
   * Every non-deleted user, newest first.
   *
   * With `q` it searches name, username, email and personnel number, which is
   * what the employee picker sends; `limit` caps that result. Each row carries
   * the personnel number and the reporting manager's name where one is set.
   * Narrowed to the caller's departments through DepartmentScopeService; MD,
   * ADMIN, EA, PA and HR see everyone. An EMPLOYEE gets a directory entry
   * (name, code, department) with no email, username or account flags.
   */
  async findAll(user: JwtPayload, activeOnly?: boolean, q?: string, limit?: number, departmentId?: string) {
    const term = q?.trim();
    const where: any = { deleted_at: null };
    if (user.role !== role_enum.HR) {
      const scope = await this.departmentScopeService.resolveDepartmentScope(user);
      Object.assign(where, DepartmentQueryHelper.buildUserDepartmentFilter(scope));
    }
    if (activeOnly) {
      where.is_active = true;
    }
    // ANDed, never assigned over the scope filter above, so asking for a
    // department outside the caller's reach narrows to nothing.
    if (departmentId) where.AND = [...(where.AND ?? []), { department_id: departmentId }];
    if (term) {
      where.OR = [
        { full_name: { contains: term, mode: 'insensitive' } },
        { username: { contains: term, mode: 'insensitive' } },
        { email: { contains: term, mode: 'insensitive' } },
        { personnel_number: { contains: term, mode: 'insensitive' } },
      ];
    }

    const users = await this.prisma.users.findMany({
      where,
      select: USER_SELECT,
      orderBy: term ? { full_name: 'asc' } : { created_at: 'desc' },
      ...(limit ? { take: limit } : {}),
    });

    const managerIds = [...new Set(users.map((u) => u.reporting_to_id).filter((id): id is string => !!id))];
    const managers = managerIds.length
      ? await this.prisma.users.findMany({
          where: { id: { in: managerIds } },
          select: { id: true, full_name: true },
        })
      : [];
    const managerName = new Map(managers.map((m) => [m.id, m.full_name]));

    return users.map((row) => {
      const full = {
        ...this.toUserResponse(row),
        reportingToName: row.reporting_to_id ? (managerName.get(row.reporting_to_id) ?? null) : null,
      };
      if (user.role !== role_enum.EMPLOYEE) return full;
      const { id, fullName, role, department, departmentId, personnelNumber, reportingToName } = full;
      return { id, fullName, role, department, departmentId, personnelNumber, reportingToName };
    });
  }

  async findOne(id: string) {
    const user = await this.prisma.users.findUnique({
      where: { id },
      select: USER_SELECT,
    });

    if (!user) throw new NotFoundException('User not found');
    return this.toUserResponse(user);
  }

  /** Throws ForbiddenException when the department is outside the caller's scope. */
  async findByDepartment(departmentId: string, user: JwtPayload) {
    const scope = await this.departmentScopeService.resolveDepartmentScope(user);
    if (!scope.unrestricted && !scope.departmentIds.includes(departmentId)) {
      throw new ForbiddenException('That is outside your department');
    }
    const users = await this.prisma.users.findMany({
      where: { department_id: departmentId, deleted_at: null },
      select: USER_SELECT,
    });

    return users.map((user) => this.toUserResponse(user));
  }

  async findAssignable(caller: JwtPayload, departmentId?: string, role?: role_enum) {
    const where: Record<string, any> = {
      is_active: true,
      deleted_at: null,
      pending_approval: false,
    };

    const scope = await this.departmentScopeService.resolveDepartmentScope(caller);

    if (!scope.unrestricted) {
      where.department_id = { in: scope.departmentIds };
      where.role = role_enum.EMPLOYEE;
    } else {
      if (departmentId && role) {
        where.role = role;
        if (role === role_enum.EMPLOYEE) {
          where.department_id = departmentId;
        } else if (role === role_enum.HOD) {
          where.hod_departments = { some: { department_id: departmentId } };
        } else if (ASSISTANT_ROLES.includes(role)) {
          where.assistant_departments = { some: { department_id: departmentId } };
        }
      } else if (departmentId) {
        where.OR = [
          { department_id: departmentId },
          { hod_departments: { some: { department_id: departmentId } } },
          { assistant_departments: { some: { department_id: departmentId } } },
        ];
      } else if (role) {
        where.role = role;
      }
    }

    const users = await this.prisma.users.findMany({
      where,
      select: USER_SELECT,
      orderBy: { full_name: 'asc' },
    });

    return users.map((u) => this.toUserResponse(u));
  }

  async create(dto: CreateUserDto, actor?: JwtPayload) {
    const existing = await this.prisma.users.findUnique({
      where: { username: dto.username },
    });
    if (existing) throw new ConflictException('Username already exists');

    const departmentIds = dto.role === role_enum.HOD ? [...new Set(dto.departmentIds ?? [])] : [];
    await this.validateRoleConstraints(dto.role, dto.departmentId, departmentIds);

    const passwordHash = await bcrypt.hash(dto.password, 12);

    const user = await this.prisma.users.create({
      data: {
        full_name: dto.fullName,
        username: dto.username,
        email: dto.email ?? null,
        password_hash: passwordHash,
        role: dto.role,
        department_id: (dto.role !== role_enum.HOD && !ASSISTANT_ROLES.includes(dto.role) && dto.role !== role_enum.PURCHASE_HEAD) ? (dto.departmentId ?? null) : null,
        is_active: dto.role === role_enum.MD || dto.role === role_enum.HOD || ASSISTANT_ROLES.includes(dto.role) || dto.role === role_enum.PURCHASE_HEAD,
        can_access_career_hr: dto.canAccessCareerHR ?? false,
      },
    });

    // HOD: create hod_departments junction rows
    if (dto.role === role_enum.HOD && dto.departmentIds && dto.departmentIds.length > 0) {
      await this.prisma.hod_departments.createMany({
        data: dto.departmentIds.map((department_id) => ({
          hod_id: user.id,
          department_id,
        })),
        skipDuplicates: true,
      });
    }

    if (dto.role === role_enum.PURCHASE_HEAD) {
      const purchaseIds = await this.getPurchaseDepartmentIds();
      if (purchaseIds.length > 0) {
        await this.prisma.hod_departments.createMany({
          data: purchaseIds.map((department_id) => ({
            hod_id: user.id,
            department_id,
          })),
          skipDuplicates: true,
        });
      }
    }

    // EA/PA: create assistant_departments junction rows
    if ((dto.role === role_enum.EA || dto.role === role_enum.PA || dto.role === role_enum.DEPARTMENT_CONTROLLER) && dto.departmentIds && dto.departmentIds.length > 0) {
      await this.prisma.assistant_departments.createMany({
        data: dto.departmentIds.map((department_id) => ({
          assistant_id: user.id,
          department_id,
        })),
        skipDuplicates: true,
      });
    }

    if (actor) {
      await writeAudit(this.prisma, {
        userId: actor.sub,
        action: 'USER_CREATED',
        entity: 'users',
        entityId: user.id,
        after: { username: user.username, role: user.role, department_id: user.department_id },
        description: `Account created with role ${user.role}`,
      });
    }
    return user;
  }

  /**
   * Apply an admin edit to one user: name, role, department, active flag and
   * CareerX access, plus the junction rows the new role needs.
   *
   * Throws NotFoundException when the user or a named department is gone,
   * ConflictException for the single-MD and one-HOD-per-department rules, and
   * BadRequestException when the edit would leave an EMPLOYEE with no
   * department. Assumes the caller is ADMIN; the controller enforces that.
   */
  async update(id: string, dto: UpdateUserDto, actor?: JwtPayload) {
    const existing = await this.ensureExists(id);
    const departmentId =
      dto.departmentId !== undefined
        ? await this.resolveDepartmentId(dto.departmentId)
        : undefined;

    const role = dto.role !== undefined ? dto.role : existing.role;

    // Clear single department_id for HOD / assistant roles / PURCHASE_HEAD
    const resolvedDeptId = (role === role_enum.HOD || ASSISTANT_ROLES.includes(role) || role === role_enum.PURCHASE_HEAD)
      ? null
      : dto.departmentId !== undefined ? departmentId : undefined;

    // department_id is the whole of an employee's scope: null means they cannot
    // file a self action and their own HOD cannot see them. Two callers used to
    // arrive here and clear it without saying so. `departmentId: null` passes
    // @IsOptional, which validates only against undefined, and resolves to null
    // below into a disconnect. And a user moved off HOD or an assistant role has
    // already had the column nulled by the branch above, so becoming an EMPLOYEE
    // without an explicit department leaves it that way.
    if (role === role_enum.EMPLOYEE) {
      const resulting = resolvedDeptId !== undefined ? resolvedDeptId : existing.department_id;
      if (!resulting) {
        throw new BadRequestException('Employee must be assigned exactly one department');
      }
    }

    const user = await this.prisma.users.update({
      where: { id },
      data: {
        ...(dto.fullName !== undefined ? { full_name: dto.fullName } : {}),
        ...(dto.role !== undefined ? { role: dto.role } : {}),
        ...(resolvedDeptId !== undefined
          ? resolvedDeptId
            ? { departments: { connect: { id: resolvedDeptId } } }
            : { departments: { disconnect: true } }
          : {}),
        ...(dto.isActive !== undefined ? { is_active: dto.isActive } : {}),
        ...(dto.canAccessCareerHR !== undefined ? { can_access_career_hr: dto.canAccessCareerHR } : {}),
      },
      select: USER_SELECT,
    });

    // Clean up unused relations if role changes
    if (dto.role !== undefined) {
      if (dto.role !== role_enum.HOD) {
        await this.prisma.hod_departments.deleteMany({ where: { hod_id: id } });
      }
      if (!ASSISTANT_ROLES.includes(dto.role) && dto.role !== role_enum.PURCHASE_HEAD) {
        await this.prisma.assistant_departments.deleteMany({ where: { assistant_id: id } });
      }
    }

    // If departmentIds is provided, sync the junction table
    if (dto.departmentIds !== undefined) {
      if (user.role === role_enum.HOD) {
        await this.prisma.hod_departments.deleteMany({ where: { hod_id: id } });
        if (dto.departmentIds.length > 0) {
          await this.prisma.hod_departments.createMany({
            data: dto.departmentIds.map((department_id) => ({
              hod_id: id,
              department_id,
            })),
            skipDuplicates: true,
          });
        }
      } else if (user.role === role_enum.PURCHASE_HEAD) {
        await this.prisma.hod_departments.deleteMany({ where: { hod_id: id } });
        const purchaseIds = await this.getPurchaseDepartmentIds();
        if (purchaseIds.length > 0) {
          await this.prisma.hod_departments.createMany({
            data: purchaseIds.map((department_id) => ({
              hod_id: id,
              department_id,
            })),
            skipDuplicates: true,
          });
        }
      } else if (ASSISTANT_ROLES.includes(user.role)) {
        await this.prisma.assistant_departments.deleteMany({ where: { assistant_id: id } });
        if (dto.departmentIds.length > 0) {
          await this.prisma.assistant_departments.createMany({
            data: dto.departmentIds.map((department_id) => ({
              assistant_id: id,
              department_id,
            })),
            skipDuplicates: true,
          });
        }
      }
    }

    const updatedUser = await this.prisma.users.findUnique({
      where: { id },
      select: USER_SELECT,
    });

    if (actor && updatedUser) {
      const tracked = ['role', 'department_id', 'is_active', 'can_access_career_hr'] as const;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const key of tracked) {
        const was = (existing as Record<string, unknown>)[key];
        const now = (updatedUser as Record<string, unknown>)[key];
        if (was !== now) {
          before[key] = was ?? null;
          after[key] = now ?? null;
        }
      }
      if (Object.keys(after).length > 0) {
        await writeAudit(this.prisma, {
          userId: actor.sub,
          action: 'role' in after ? 'USER_ROLE_CHANGED' : 'USER_UPDATED',
          entity: 'users',
          entityId: id,
          before,
          after,
          description: 'role' in after ? `Role changed to ${String(after.role)}` : 'Account settings changed',
        });
      }
    }

    return this.toUserResponse(updatedUser);
  }

  async remove(id: string, actor?: JwtPayload) {
    const target = await this.ensureExists(id);

    await this.prisma.$transaction(async (tx) => {
      await tx.users.update({ where: { id }, data: { deleted_at: new Date() } });
      if (actor) {
        await writeAudit(tx, { userId: actor.sub, action: 'USER_DELETED', entity: 'users', entityId: id, before: { role: target.role, department_id: target.department_id }, description: 'Account removed' });
      }
    });

    return { message: 'User deleted successfully' };
  }

  async findPending(user: JwtPayload) {
    const where: Record<string, any> = {
      pending_approval: true,
      deleted_at: null,
    };

    if (user.role === role_enum.HOD) {
      const deptIds = user.departmentIds ?? (user.departmentId ? [user.departmentId] : []);
      where.department_id = { in: deptIds };
    }

    const users = await this.prisma.users.findMany({
      where,
      select: USER_SELECT,
      orderBy: { created_at: 'asc' },
    });

    return users.map((pendingUser) => this.toUserResponse(pendingUser));
  }

  async activate(id: string, user: JwtPayload) {
    return this.approve(id, user);
  }

  async approve(id: string, user: JwtPayload) {
    const target = await this.ensureExists(id);

    if (!target.pending_approval) {
      throw new BadRequestException('User is not pending approval');
    }

    if (user.role === role_enum.HOD) {
      const deptIds = user.departmentIds ?? (user.departmentId ? [user.departmentId] : []);
      if (!deptIds.includes(target.department_id ?? '')) {
        throw new ForbiddenException('Not authorized to approve this user');
      }
    }

    await this.validateRoleConstraints(target.role, target.department_id);

    await this.prisma.$transaction(async (tx) => {
      await tx.users.update({ where: { id }, data: { is_active: true, pending_approval: false } });
      await writeAudit(tx, { userId: user.sub, action: 'USER_APPROVED', entity: 'users', entityId: id, before: { pending_approval: true }, after: { is_active: true, pending_approval: false, role: target.role }, description: 'Registration approved' });
    });

    return { message: 'User approved successfully' };
  }

  async reject(id: string, user: JwtPayload) {
    const target = await this.ensureExists(id);

    if (!target.pending_approval) {
      throw new BadRequestException('User is not pending approval');
    }

    if (user.role === role_enum.HOD) {
      const deptIds = user.departmentIds ?? (user.departmentId ? [user.departmentId] : []);
      if (!deptIds.includes(target.department_id ?? '')) {
        throw new ForbiddenException('Not authorized to reject this user');
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.users.update({ where: { id }, data: { is_active: false, pending_approval: false } });
      await writeAudit(tx, { userId: user.sub, action: 'USER_REJECTED', entity: 'users', entityId: id, before: { pending_approval: true }, after: { is_active: false, pending_approval: false }, description: 'Registration rejected' });
    });

    return { message: 'User rejected successfully' };
  }

  async findPasswordResetRequests(user: JwtPayload) {
    const where: Record<string, any> = { status: 'PENDING' };

    if (user.role === role_enum.HOD) {
      const deptIds = user.departmentIds ?? (user.departmentId ? [user.departmentId] : []);
      where.users = { department_id: { in: deptIds } };
    }

    return this.prisma.passwordResetRequest.findMany({
      where,
      select: {
        id: true,
        status: true,
        created_at: true,
        users: {
          select: {
            id: true,
            full_name: true,
            username: true,
            departments: { select: { name: true } },
          },
        },
      },
      orderBy: { created_at: 'asc' },
    });
  }

  /**
   * Issue a temporary password for a `password_reset_requests` entry.
   *
   * Throws `ForbiddenException` for a HOD outside their departments, and for
   * anyone but an ADMIN aiming at an account they do not outrank.
   */
  async resetPassword(id: string, actor: JwtPayload) {
    const target = await this.ensureExists(id);

    if (!outranksForReset(actor, target)) {
      throw new ForbiddenException('Not authorized to reset this user password');
    }
    if (actor.role === role_enum.HOD) {
      const deptIds = actor.departmentIds ?? (actor.departmentId ? [actor.departmentId] : []);
      if (!deptIds.includes(target.department_id ?? '')) {
        throw new ForbiddenException('Not authorized to reset this user password');
      }
    }

    const tempPassword = this.generateTempPassword();
    const passwordHash = await bcrypt.hash(tempPassword, this.BCRYPT_ROUNDS);

    await this.prisma.$transaction([
      this.prisma.users.update({
        where: { id },
        data: { password_hash: passwordHash, password_changed_at: new Date() },
      }),
      this.prisma.passwordResetRequest.updateMany({
        where: { user_id: id, status: 'PENDING' },
        data: { status: 'RESOLVED', temp_password: passwordHash },
      }),
    ]);
    this.notificationsGateway.disconnectUser(id);

    await writeAudit(this.prisma, {
      userId: actor.sub,
      action: 'USER_PASSWORD_RESET',
      entity: 'users',
      entityId: id,
      description: 'A temporary password was issued',
    });

    return {
      message: 'Temporary password generated. Share with user securely.',
      tempPassword,
    };
  }

  /**
   * Set another person's password, chosen by the caller.
   *
   * MD, EA and PA follow `canResetPassword`; ADMIN may reset anyone but
   * themselves. In one transaction the new hash is stored with
   * `password_changed_at` (which revokes every token the account holds), open
   * reset codes are spent, pending reset requests are closed, and the audit row
   * is written. Open sockets are dropped afterwards. Refusals of a real target
   * are audited too. Nothing returned or logged carries the password.
   *
   * Throws `HttpException` 429 past ten attempts a minute, `NotFoundException`,
   * `ForbiddenException`, and `BadRequestException` for a mismatched
   * confirmation or an account that cannot sign in.
   */
  async adminResetPassword(id: string, dto: AdminResetPasswordDto, actor: JwtPayload) {
    this.throttleReset(actor.sub);

    const target = await this.prisma.users.findUnique({
      where: { id },
      select: {
        id: true,
        role: true,
        email: true,
        is_active: true,
        pending_approval: true,
        deleted_at: true,
        departments: { select: { name: true } },
      },
    });
    if (!target || target.deleted_at) throw new NotFoundException('User not found');

    const allowed =
      actor.role === role_enum.ADMIN ? outranksForReset(actor, target) : canResetPassword(actor, target);
    const cannotSignIn = !target.is_active || target.pending_approval;
    if (!allowed || cannotSignIn) {
      await writeAudit(this.prisma, {
        userId: actor.sub,
        action: 'ADMIN_PASSWORD_RESET',
        entity: 'users',
        entityId: id,
        after: { outcome: 'REFUSED', actorRole: actor.role },
      });
      if (cannotSignIn) throw new BadRequestException('This account is not active');
      throw new ForbiddenException('You cannot reset the password of this account');
    }
    if (dto.newPassword !== dto.confirmPassword) {
      throw new BadRequestException('The two passwords do not match');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, this.BCRYPT_ROUNDS);
    await this.prisma.$transaction(async (tx) => {
      await tx.users.update({
        where: { id },
        data: { password_hash: passwordHash, password_changed_at: new Date() },
      });
      await tx.passwordResetRequest.updateMany({
        where: { user_id: id, status: 'PENDING' },
        data: { status: 'RESOLVED' },
      });
      if (target.email) {
        await tx.otpVerification.updateMany({
          where: { email: target.email, type: 'PASSWORD_RESET', isUsed: false },
          data: { isUsed: true },
        });
      }
      await writeAudit(tx, {
        userId: actor.sub,
        action: 'ADMIN_PASSWORD_RESET',
        entity: 'users',
        entityId: id,
        after: { outcome: 'SUCCESS', actorRole: actor.role },
        description: 'Password set by an administrator; existing sessions ended',
      });
    });
    this.notificationsGateway.disconnectUser(id);

    return { message: 'Password updated. The employee has to sign in again.' };
  }

  // ponytail: per process, so N instances allow N times as many. Move to Redis
  // if the API is ever run as more than one.
  private readonly resetAttempts = new Map<string, number[]>();

  private throttleReset(actorId: string) {
    const now = Date.now();
    const recent = (this.resetAttempts.get(actorId) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= 10) {
      throw new HttpException('Too many password resets. Try again in a minute.', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.resetAttempts.set(actorId, [...recent, now]);
  }

  private async ensureExists(id: string) {
    const user = await this.prisma.users.findUnique({
      where: { id },
      select: {
        id: true,
        role: true,
        department_id: true,
        is_active: true,
        pending_approval: true,
        deleted_at: true,
        can_access_career_hr: true,
      },
    });

    if (!user || user.deleted_at) throw new NotFoundException('User not found');
    return user;
  }

  private toUserResponse(user: any) {
    let departmentName = user.departments?.name || null;
    let departmentIds: string[] = [];

    if (user.role === role_enum.HOD && user.hod_departments) {
      departmentName = user.hod_departments
        .map((hd: any) => hd.departments?.name)
        .filter(Boolean)
        .join(', ');
      departmentIds = user.hod_departments.map((hd: any) => hd.department_id);
    } else if (user.role === role_enum.PURCHASE_HEAD) {
      departmentName = 'Purchase Agro, Purchase Non Agro';
    } else if (ASSISTANT_ROLES.includes(user.role) && user.assistant_departments) {
      departmentName = user.assistant_departments
        .map((ad: any) => ad.departments?.name)
        .filter(Boolean)
        .join(', ');
      departmentIds = user.assistant_departments.map((ad: any) => ad.department_id);
    } else if (user.department_id) {
      departmentIds = [user.department_id];
    }

    return {
      id: user.id,
      username: user.username,
      fullName: user.full_name,
      email: user.email,
      role: user.role,
      status: this.getUserStatus(user),
      isActive: user.is_active,
      pendingApproval: user.pending_approval,
      departmentId: user.department_id,
      departmentIds,
      department: departmentName,
      canAccessCareerHR: user.can_access_career_hr ?? false,
      personnelNumber: user.personnel_number ?? null,
      reportingToId: user.reporting_to_id ?? null,
      createdAt: user.created_at,
    };
  }

  private getUserStatus(user: Pick<SelectedUser, 'is_active' | 'pending_approval'>) {
    if (user.pending_approval) return 'PENDING';
    if (user.is_active) return 'ACTIVE';
    return 'REJECTED';
  }

  private async resolveDepartmentId(department: string | undefined) {
    if (!department) return null;

    const existingDepartment = this.isUuid(department)
      ? await this.prisma.departments.findUnique({ where: { id: department } })
      : await this.prisma.departments.findUnique({ where: { name: department } });

    if (!existingDepartment || !existingDepartment.is_active) {
      throw new NotFoundException('Department not found or inactive');
    }

    return existingDepartment.id;
  }

  private isUuid(value: string) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  }

  private generateTempPassword(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789@#$';
    return Array.from({ length: 10 }, () =>
      chars.charAt(Math.floor(Math.random() * chars.length)),
    ).join('');
  }

  private async getPurchaseDepartmentIds() {
    const departments = await this.prisma.departments.findMany({
      where: {
        is_active: true,
        name: { in: ['Purchase Agro', 'Purchase Non Agro'] },
      },
      select: { id: true },
    });

    return departments.map((department) => department.id);
  }
}
