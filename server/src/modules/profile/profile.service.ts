import { writeAudit } from '../../common/helpers/audit.helper';
import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ProfileResponseDto } from './dto/profile.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { role_enum } from '@prisma/client';

@Injectable()
export class ProfileService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(userId: string): Promise<ProfileResponseDto> {
    const user = await this.prisma.users.findUnique({
      where: { id: userId },
      select: {
        id: true,
        full_name: true,
        email: true,
        username: true,
        mobile_number: true,
        role: true,
        department_id: true,
        can_access_career_hr: true,
        date_of_birth: true,
        created_at: true,
        departments: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return this.mapProfile(user);
  }

  /**
   * Updates the caller's own record. Only the fields present on the DTO move;
   * `dateOfBirth` additionally accepts null, which clears it and takes the
   * person off the dashboard birthday card for good.
   *
   * Throws ConflictException when the email or username is taken by somebody
   * else, and whatever Prisma throws if the row has since been deleted.
   */
  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<ProfileResponseDto> {
    if (dto.email) {
      const existing = await this.prisma.users.findFirst({
        where: {
          email: dto.email,
          id: { not: userId },
        },
      });

      if (existing) {
        throw new ConflictException('Email already in use');
      }
    }

    if (dto.username) {
      const existing = await this.prisma.users.findFirst({
        where: {
          username: dto.username,
          id: { not: userId },
        },
      });

      if (existing) {
        throw new ConflictException('Username already in use');
      }
    }

    const updateData: any = {};
    if (dto.fullName !== undefined) updateData.full_name = dto.fullName;
    if (dto.email !== undefined) updateData.email = dto.email;
    if (dto.username !== undefined) updateData.username = dto.username;
    if (dto.mobileNumber !== undefined) updateData.mobile_number = dto.mobileNumber;
    // null clears it. `undefined` leaves it alone, so a form that never
    // shows the field cannot wipe someone's birthday by omission.
    if (dto.dateOfBirth !== undefined) {
      updateData.date_of_birth = dto.dateOfBirth ? new Date(dto.dateOfBirth) : null;
    }

    // Which fields moved, not what they became: names, numbers and birthdays are personal.
    const changedFields = Object.keys(updateData);
    const updated = await this.prisma.$transaction(async (tx) => {
    const row = await tx.users.update({
      where: { id: userId },
      data: updateData,
      select: {
        id: true,
        full_name: true,
        email: true,
        username: true,
        mobile_number: true,
        role: true,
        department_id: true,
        can_access_career_hr: true,
        date_of_birth: true,
        created_at: true,
        departments: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });
    if (changedFields.length > 0) {
      await writeAudit(tx, { userId, action: 'PROFILE_UPDATED', entity: 'users', entityId: userId, after: { fields: changedFields }, description: 'Own profile details changed' });
    }
    return row;
    });

    return this.mapProfile(updated);
  }

  private async mapProfile(user: {
    id: string;
    full_name: string;
    email: string;
    username: string;
    mobile_number: string | null;
    role: role_enum;
    department_id: string | null;
    can_access_career_hr: boolean;
    date_of_birth: Date | null;
    created_at: Date | null;
    departments: { id: string; name: string } | null;
  }): Promise<ProfileResponseDto> {
    let departmentId: string | null = user.department_id;
    let departmentName: string | null | undefined = user.departments?.name ?? null;
    let departmentIds: string[] | undefined;
    let departmentNames: string[] | undefined;

    if (user.role === role_enum.HOD) {
      const hodDepts = await this.prisma.hod_departments.findMany({
        where: { hod_id: user.id },
        select: { 
          department_id: true,
          departments: { select: { name: true } }
        },
      });

      if (hodDepts.length > 0) {
        departmentIds = hodDepts.map((d) => d.department_id);
        departmentNames = hodDepts.map((d) => d.departments.name);
        departmentId = departmentIds[0] ?? null;
        departmentName = departmentNames[0] ?? null;
      }
    } else if (user.role === role_enum.EA || user.role === role_enum.PA || user.role === role_enum.DEPARTMENT_CONTROLLER) {
      const assistantDepts = await this.prisma.assistant_departments.findMany({
        where: { assistant_id: user.id },
        select: { 
          department_id: true,
          departments: { select: { name: true } }
        },
      });

      if (assistantDepts.length > 0) {
        departmentIds = assistantDepts.map((d) => d.department_id);
        departmentNames = assistantDepts.map((d) => d.departments.name);
        departmentId = departmentIds[0] ?? null;
        departmentName = departmentNames[0] ?? null;
      }
    }

    return {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      username: user.username,
      mobileNumber: user.mobile_number,
      designation: user.role as string,
      role: user.role as string,
      departmentId,
      departmentName,
      departmentIds,
      departmentNames,
      dateOfBirth: user.date_of_birth,
      createdAt: user.created_at,
      canAccessCareerHR: user.can_access_career_hr,
    };
  }
}
