import { role_enum } from '@prisma/client';

import {
  isDigitalMarketingDepartment,
  isRestrictedFromDigitalMarketing,
} from '../../common/helpers/department-restriction.helper';

/** Who may set another person's password from the employee directory. */
export const PASSWORD_RESET_ROLES: role_enum[] = [role_enum.MD, role_enum.EA, role_enum.PA];

const STAFF: role_enum[] = [
  role_enum.EMPLOYEE,
  role_enum.HOD,
  role_enum.DEPARTMENT_CONTROLLER,
  role_enum.PURCHASE_HEAD,
  role_enum.HR,
];

/** Accounts nobody below may take over by resetting their password. */
const PRIVILEGED: role_enum[] = [role_enum.MD, role_enum.ADMIN, role_enum.EA, role_enum.PA];

/**
 * Whether `actor` may reset `target` by rank. The MD reaches staff and the EA
 * and PA; the EA and PA reach staff only. Nobody reaches the MD, an ADMIN, a
 * vendor, or themselves.
 */
export function outranksForReset(
  actor: { sub: string; role: role_enum },
  target: { id: string; role: role_enum },
): boolean {
  if (actor.sub === target.id) return false;
  if (actor.role === role_enum.ADMIN) return true;
  if (actor.role === role_enum.MD && (target.role === role_enum.EA || target.role === role_enum.PA)) {
    return true;
  }
  return !PRIVILEGED.includes(target.role) && target.role !== role_enum.VENDOR;
}

/**
 * The full rule for the directory action: an authorised role, a staff account
 * that can actually sign in, and the same Digital Marketing exclusion MD, EA and
 * PA have everywhere else.
 */
export function canResetPassword(
  actor: { sub: string; role: role_enum },
  target: {
    id: string;
    role: role_enum;
    is_active: boolean | null;
    departments?: { name: string } | null;
  },
): boolean {
  if (!PASSWORD_RESET_ROLES.includes(actor.role)) return false;
  if (!target.is_active) return false;
  if (!STAFF.includes(target.role) && !PRIVILEGED.includes(target.role)) return false;
  if (!outranksForReset(actor, target)) return false;
  return !(
    isRestrictedFromDigitalMarketing(actor.role) &&
    isDigitalMarketingDepartment(target.departments?.name)
  );
}
