import { Prisma } from '@prisma/client';

export const RESOURCE_KINDS = ['PERSON', 'EQUIPMENT', 'MATERIAL', 'SERVICE', 'OTHER'] as const;
export const RISK_KINDS = ['RISK', 'BLOCKER', 'DEPENDENCY'] as const;
export const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH'] as const;
export const RISK_STATUSES = ['OPEN', 'MITIGATING', 'RESOLVED', 'ACCEPTED'] as const;

/** A project in one of these states takes no more planning changes. */
export const CLOSED_STATES = ['COMPLETED', 'CANCELLED', 'ARCHIVED'] as const;

/**
 * The three amounts on a budget line only make sense in order: what was asked
 * for, what was released, what was used. Returns the first rule broken, or
 * null. Decimal in, so no amount is ever a float.
 */
export function budgetLineProblem(planned: Prisma.Decimal, allocated: Prisma.Decimal, spent: Prisma.Decimal): string | null {
  if (planned.lessThanOrEqualTo(0)) return 'The planned amount has to be more than zero';
  if (allocated.lessThan(0) || spent.lessThan(0)) return 'Amounts cannot be negative';
  if (allocated.greaterThan(planned)) return `The allocation of ${allocated.toFixed(2)} is more than the planned ${planned.toFixed(2)}`;
  if (spent.greaterThan(allocated)) return `${spent.toFixed(2)} spent is more than the ${allocated.toFixed(2)} allocated. Ask for more allocation first.`;
  return null;
}

/** Same ordering for people, equipment and anything else counted: needed, then given, never more given than needed. */
export function resourceProblem(planned: Prisma.Decimal, allocated: Prisma.Decimal): string | null {
  if (planned.lessThanOrEqualTo(0)) return 'The quantity needed has to be more than zero';
  if (allocated.lessThan(0)) return 'The quantity allocated cannot be negative';
  if (allocated.greaterThan(planned)) return `${allocated.toString()} allocated is more than the ${planned.toString()} needed`;
  return null;
}

/** Totals for a set of lines. Remaining is allocated less spent: what can still be used. */
export function budgetTotals(lines: { planned_amount: Prisma.Decimal; allocated_amount: Prisma.Decimal; spent_amount: Prisma.Decimal }[]) {
  const sum = (pick: (l: (typeof lines)[number]) => Prisma.Decimal) => lines.reduce((acc, l) => acc.plus(pick(l)), new Prisma.Decimal(0));
  const planned = sum((l) => l.planned_amount);
  const allocated = sum((l) => l.allocated_amount);
  const spent = sum((l) => l.spent_amount);
  return {
    planned: planned.toFixed(2),
    allocated: allocated.toFixed(2),
    spent: spent.toFixed(2),
    unallocated: planned.minus(allocated).toFixed(2),
    remaining: allocated.minus(spent).toFixed(2),
  };
}
