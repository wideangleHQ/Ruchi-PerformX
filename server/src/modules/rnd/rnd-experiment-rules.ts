/** Where the work is. A review is separate: see `ReviewState`. */
export const STAGES = ['PLANNED', 'IN_PROGRESS', 'ANALYSIS', 'CONCLUDED', 'ARCHIVED'] as const;
export type Stage = (typeof STAGES)[number];

export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

/** Where the sign-off is. */
export type ReviewState = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'RETURNED' | 'REJECTED';

const STAGE_MOVES: Record<Stage, Stage[]> = {
  PLANNED: ['IN_PROGRESS', 'ARCHIVED'],
  IN_PROGRESS: ['ANALYSIS', 'PLANNED', 'ARCHIVED'],
  ANALYSIS: ['IN_PROGRESS', 'CONCLUDED'],
  CONCLUDED: ['ARCHIVED'],
  ARCHIVED: [],
};

const REVIEW_MOVES: Record<ReviewState, ReviewState[]> = {
  DRAFT: ['SUBMITTED'],
  RETURNED: ['SUBMITTED'],
  REJECTED: ['SUBMITTED'],
  SUBMITTED: ['APPROVED', 'RETURNED', 'REJECTED'],
  APPROVED: [],
};

export const canMoveStage = (from: Stage, to: Stage) => STAGE_MOVES[from]?.includes(to) ?? false;
export const canMoveReview = (from: ReviewState, to: ReviewState) => REVIEW_MOVES[from]?.includes(to) ?? false;

/** The write-up is locked while it is being reviewed and once it is approved. */
export const canEditWriteUp = (review: ReviewState, stage: Stage) =>
  stage !== 'ARCHIVED' && (review === 'DRAFT' || review === 'RETURNED' || review === 'REJECTED');

/**
 * Why a stage move is not allowed beyond the table above, or null when it is.
 * A conclusion is something somebody approved: ANALYSIS only becomes CONCLUDED
 * once the review is approved, and nothing is submitted without findings and a
 * conclusion to read.
 */
export function stageBlocker(to: Stage, review: ReviewState): string | null {
  if (to === 'CONCLUDED' && review !== 'APPROVED') return 'An experiment is concluded once its findings have been approved';
  return null;
}

/** What has to be written before a review can start. */
export function submissionBlocker(e: { findings?: string | null; conclusion?: string | null; stage: Stage }): string | null {
  if (e.stage === 'PLANNED') return 'Start the experiment before submitting its findings';
  if (!e.findings?.trim()) return 'Write the findings before submitting';
  if (!e.conclusion?.trim()) return 'Write the conclusion before submitting';
  return null;
}
