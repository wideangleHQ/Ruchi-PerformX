import { Prisma } from '@prisma/client';

/**
 * Where an event budget is in its approval. The plan is only ever in one of
 * these, and `canMove` is the whole list of ways between them.
 */
export type PlanState = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'RETURNED';

const MOVES: Record<PlanState, PlanState[]> = {
  DRAFT: ['SUBMITTED'],
  // A returned or rejected plan is corrected and sent again; it is never approved in place.
  RETURNED: ['SUBMITTED'],
  REJECTED: ['SUBMITTED'],
  SUBMITTED: ['APPROVED', 'REJECTED', 'RETURNED'],
  // Changing an approved budget is a new submission, with the old approval standing
  // as history rather than as permission.
  APPROVED: ['SUBMITTED'],
};

export const canMove = (from: PlanState, to: PlanState) => MOVES[from]?.includes(to) ?? false;

/**
 * Lines can be edited whenever nobody is deciding on them. Editing an approved
 * plan drafts a change: the approved budget, which is what caps spending, stays
 * where it was until a new submission is approved.
 */
export const canEditBudget = (state: PlanState) => state !== 'SUBMITTED';

export interface SpendCheck {
  ok: boolean;
  reason?: string;
}

/**
 * May `delta` more be spent against this event? Only once the budget is
 * approved, and never past it. A negative delta (a refund or a deleted item)
 * always passes: taking spending off cannot breach anything. Decimal in, so no
 * amount here is a float.
 *
 * `state` of null means the event predates the workflow and is not checked.
 */
export function checkSpend(
  state: PlanState | null,
  approved: Prisma.Decimal | null,
  alreadySpent: Prisma.Decimal,
  delta: Prisma.Decimal,
): SpendCheck {
  if (state === null || delta.lessThanOrEqualTo(0)) return { ok: true };
  if (state !== 'APPROVED' || approved === null) {
    return {
      ok: false,
      reason:
        state === 'SUBMITTED'
          ? 'The budget is waiting for a decision. Spending opens once it is approved.'
          : 'The budget has not been approved. Spending opens once it is.',
    };
  }
  const after = alreadySpent.plus(delta);
  if (after.greaterThan(approved)) {
    return {
      ok: false,
      reason: `That would take spending to ${after.toFixed(2)}, ${after.minus(approved).toFixed(2)} over the approved budget of ${approved.toFixed(2)}. Ask for a budget change first.`,
    };
  }
  return { ok: true };
}

/** The sum of line amounts, as a Decimal. */
export const total = (amounts: readonly Prisma.Decimal[]) =>
  amounts.reduce((sum, amount) => sum.plus(amount), new Prisma.Decimal(0));
