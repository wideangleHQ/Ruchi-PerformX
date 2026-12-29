// src/common/types/jwt-payload.type.ts

import { role_enum } from '@prisma/client';

export interface JwtPayload {
  sub: string;
  username: string;
  role: role_enum;            // MD | HOD | EMPLOYEE | ADMIN | EA | PA
  departmentId: string | null; // kept for EMPLOYEE / MD backward compat
  departmentIds: string[];     // HOD / EA / PA: all assigned dept IDs; others: [] or [departmentId]
  departmentName?: string | null; // Department name for display (primarily for EMPLOYEE role)
  fullName?: string;          // User's full name
  canAccessCareerHR: boolean;
  iat?: number;
  exp?: number;
  /** `password_changed_at` when the token was issued, 0 if never. See session.helper. */
  pwdAt?: number;
}
