import { UnauthorizedException } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { JwtPayload } from '../types/jwt-payload.type';

/** The value a token carries to say which password it was issued under. */
export function passwordStamp(changedAt: Date | null | undefined): number {
  return changedAt ? changedAt.getTime() : 0;
}

/**
 * Rejects a verified token whose account is gone or whose password has changed
 * since it was issued. This is the whole of session revocation: there are no
 * refresh tokens and no session table, so anything that writes `password_hash`
 * must also write `password_changed_at`.
 *
 * Tokens carry `pwdAt` and must match it exactly, so a token issued in the same
 * second as a reset is still told apart. Tokens signed before `pwdAt` existed
 * fall back to comparing `iat`.
 *
 * Throws `UnauthorizedException`.
 */
export async function assertSessionCurrent(
  prisma: Pick<PrismaService, 'users'>,
  payload: JwtPayload & { iat?: number },
): Promise<void> {
  // ponytail: one primary key lookup per request. Cache it in Redis, cleared on
  // password change, if it ever shows in the slow query log.
  const user = await prisma.users.findUnique({
    where: { id: payload.sub },
    select: { is_active: true, deleted_at: true, password_changed_at: true },
  });
  if (!user || user.deleted_at || user.is_active === false) {
    throw new UnauthorizedException('Account inactive or not found');
  }

  const stamp = passwordStamp(user.password_changed_at);
  const stale =
    payload.pwdAt !== undefined
      ? payload.pwdAt !== stamp
      : (payload.iat ?? 0) * 1000 < stamp;
  if (stale) throw new UnauthorizedException('Session expired. Please sign in again.');
}
