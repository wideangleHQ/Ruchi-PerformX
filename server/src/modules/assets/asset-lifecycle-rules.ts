export const CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'POOR'] as const;
export const AVAILABILITIES = ['IN_USE', 'AVAILABLE', 'IN_REPAIR', 'RETIRED', 'DISPOSED'] as const;
/** What a person may set by hand. Repair, retired and disposed only come from their own actions. */
export const SETTABLE_AVAILABILITIES = ['IN_USE', 'AVAILABLE'] as const;
export const REQUEST_KINDS = ['DEPARTMENT_TRANSFER', 'RETIRE', 'DISPOSE'] as const;
export const LIFECYCLE_TYPES = ['HARDWARE', 'LICENSE', 'OTHER'] as const;

export type Availability = (typeof AVAILABILITIES)[number];
export type RequestKind = (typeof REQUEST_KINDS)[number];

/** Retired and disposed assets take no more changes except documents. */
export const isFinal = (a: string) => a === 'RETIRED' || a === 'DISPOSED';

/**
 * Whether a sensitive request makes sense for an asset in this state. Disposal
 * follows retirement, so an asset cannot be written off while still in use.
 * Returns the reason it does not, or null.
 */
export function requestBlocker(kind: RequestKind, availability: string): string | null {
  if (availability === 'DISPOSED') return 'This asset has been disposed of';
  if (kind === 'DISPOSE') return availability === 'RETIRED' ? null : 'Retire the asset before disposing of it';
  if (availability === 'RETIRED') return 'This asset is retired';
  if (availability === 'IN_REPAIR') return 'Finish the repair before retiring or moving this asset';
  return null;
}

/** Repair starts from a working state and finishes only from repair. */
export function maintenanceBlocker(action: 'START' | 'FINISH', availability: string): string | null {
  if (action === 'START') return isFinal(availability) ? 'A retired or disposed asset cannot go for repair' : availability === 'IN_REPAIR' ? 'Already in repair' : null;
  return availability === 'IN_REPAIR' ? null : 'This asset is not in repair';
}
