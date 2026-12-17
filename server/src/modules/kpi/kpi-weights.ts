import { BadRequestException } from '@nestjs/common';
import { Prisma, role_enum } from '@prisma/client';

import { ALLOCATING_STATUSES } from './kpi-lifecycle';

/**
 * Weight of an owner's INDIVIDUAL KPIs.
 *
 * The set is every PENDING_APPROVAL or PUBLISHED individual KPI of one owner
 * whose period overlaps the one asked about, the same set `allocatingKpis`
 * has always measured. Weights are stored as Decimal(5,2) and handled here as
 * integer hundredths, so 33.33 + 33.33 + 33.34 is arithmetic on 3333, 3333 and
 * 3334, never on floats.
 *
 * A set is SYSTEM managed until a manager saves a distribution, which sets
 * `weight_customized` on its rows. System sets are re-split equally on every
 * change of membership. Customized sets are never rewritten by the system: a
 * new KPI enters at 0 and a removed one leaves a gap, and either shows as
 * needing review until a manager saves a distribution totalling 100 again.
 */

export const TOTAL_CENTS = 10000;

/** Who may save a distribution. Their reach is still decided per department. */
export const WEIGHT_MANAGER_ROLES: role_enum[] = [role_enum.MD, role_enum.EA, role_enum.HOD];

/** Hundredths of a percent, as an integer. */
export function toCents(weight: number | Prisma.Decimal): number {
  return Math.round(Number(weight) * 100);
}

/**
 * `n` equal shares of 100.00 that sum to exactly 100.00. Shares differ by at
 * most one hundredth, and the extra hundredths go to the earliest KPIs, so the
 * same set always splits the same way. Three KPIs: 33.34, 33.33, 33.33.
 */
export function equalSplitCents(n: number): number[] {
  if (n < 1) return [];
  const base = Math.floor(TOTAL_CENTS / n);
  const extra = TOTAL_CENTS - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

type SetRow = { id: string; weight: Prisma.Decimal; weight_customized: boolean };

/** Where clause for the set `ownerId` carries over a period. */
export function allocatingWhere(
  ownerId: string,
  start: Date,
  end: Date,
  excludeId?: string,
): Prisma.kpisWhereInput {
  return {
    scope: 'INDIVIDUAL',
    owner_user_id: ownerId,
    status: { in: ALLOCATING_STATUSES },
    period_start: { lte: end },
    period_end: { gte: start },
    ...(excludeId && { id: { not: excludeId } }),
  };
}

/** What a reader needs to know about a set: its total, and whether it waits on a manager. */
export function describeSet(rows: Pick<SetRow, 'weight' | 'weight_customized'>[]) {
  const total = rows.reduce((sum, row) => sum + toCents(row.weight), 0);
  const customized = rows.some((row) => row.weight_customized);
  // A KPI added to a customized set sits at 0 until a manager weighs it.
  const unweighed = rows.some((row) => toCents(row.weight) === 0);
  return { total: total / 100, customized, needs_review: customized && (total !== TOTAL_CENTS || unweighed) };
}

/**
 * Take the owner's row lock so two writers on one person's KPIs queue instead
 * of interleaving, then read the set. Every weight write goes through here.
 * Assumes it runs inside a transaction.
 */
async function lockedSet(
  tx: Prisma.TransactionClient,
  ownerId: string,
  start: Date,
  end: Date,
) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${ownerId}::uuid FOR UPDATE`;
  return tx.kpis.findMany({
    where: allocatingWhere(ownerId, start, end),
    select: { id: true, name: true, weight: true, weight_customized: true },
    orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
  });
}

export type WeightChange = { id: string; name: string; before: number; after: number };

/**
 * Re-split a system managed set equally. Does nothing to a customized set, or
 * to rows already at their share. Returns the rows it moved, for the audit log.
 */
export async function rebalanceSet(
  tx: Prisma.TransactionClient,
  ownerId: string,
  start: Date,
  end: Date,
): Promise<WeightChange[]> {
  const rows = await lockedSet(tx, ownerId, start, end);
  if (rows.length === 0 || rows.some((row) => row.weight_customized)) return [];

  const shares = equalSplitCents(rows.length);
  const changes: WeightChange[] = [];
  for (const [i, row] of rows.entries()) {
    const before = toCents(row.weight);
    if (before === shares[i]) continue;
    await tx.kpis.update({
      where: { id: row.id },
      data: { weight: shares[i]! / 100, updated_at: new Date() },
    });
    changes.push({ id: row.id, name: row.name, before: before / 100, after: shares[i]! / 100 });
  }
  return changes;
}

/**
 * Save a manager's distribution for a set. All or nothing: the entries have to
 * name exactly the KPIs in the set, each between 0.01 and 100, and total
 * exactly 100.00.
 *
 * Throws `BadRequestException` naming the problem; nothing is written first.
 */
export async function saveDistribution(
  tx: Prisma.TransactionClient,
  ownerId: string,
  start: Date,
  end: Date,
  entries: { kpi_id: string; weight: number }[],
): Promise<WeightChange[]> {
  const rows = await lockedSet(tx, ownerId, start, end);
  const byId = new Map(entries.map((entry) => [entry.kpi_id, toCents(entry.weight)]));
  if (byId.size !== entries.length) {
    throw new BadRequestException('A KPI appears more than once');
  }
  const missing = rows.filter((row) => !byId.has(row.id));
  const unknown = entries.filter((entry) => !rows.some((row) => row.id === entry.kpi_id));
  if (rows.length === 0 || missing.length > 0 || unknown.length > 0) {
    throw new BadRequestException(
      'The weights have to cover every active KPI of this employee in the period, and nothing else. Reload and try again.',
    );
  }
  for (const [kpiId, cents] of byId) {
    if (!(cents >= 1 && cents <= TOTAL_CENTS)) {
      throw new BadRequestException(`Weight for KPI ${kpiId} has to be between 0.01 and 100`);
    }
  }
  const total = [...byId.values()].reduce((sum, cents) => sum + cents, 0);
  if (total !== TOTAL_CENTS) {
    throw new BadRequestException(`The weights total ${total / 100}%, they have to total 100%`);
  }

  const changes: WeightChange[] = [];
  for (const row of rows) {
    const after = byId.get(row.id)!;
    const before = toCents(row.weight);
    await tx.kpis.update({
      where: { id: row.id },
      data: { weight: after / 100, weight_customized: true, updated_at: new Date() },
    });
    if (before !== after) {
      changes.push({ id: row.id, name: row.name, before: before / 100, after: after / 100 });
    }
  }
  return changes;
}
