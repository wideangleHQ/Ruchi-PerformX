import { Prisma } from '@prisma/client';

/** Anything that can write an audit row: the Prisma client or a transaction on it. */
type AuditDb = { audit_logs: { create: (args: Prisma.audit_logsCreateArgs) => Promise<unknown> } };

export interface AuditInput {
  userId: string;
  /** What happened, as VERB_NOUN in capitals, e.g. `KPI_OWNER_CHANGED`. */
  action: string;
  /** The kind of record, the table-style name the module already uses (`tasks`, `kpi`, `leave`). */
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  /** A sentence a person can read without opening the record. */
  description?: string;
  /** Where the action came from when it matters, e.g. `export`. */
  source?: string;
}

const SECRET = /pass(word)?|token|secret|hash|otp/i;

/**
 * Drops anything that looks like a credential before a value reaches the log,
 * at any depth. Audit rows are read by managers; they must never carry what
 * would let one of them sign in as somebody else.
 */
export function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value instanceof Date) return value.toISOString();
  // Decimals and the like know how to write themselves; do not walk their insides.
  if (value && typeof (value as { toJSON?: unknown }).toJSON === 'function') return (value as { toJSON: () => unknown }).toJSON();
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !SECRET.test(key))
        .map(([key, inner]) => [key, scrub(inner)]),
    );
  }
  return value;
}

/**
 * Writes one audit row. Pass the transaction client when the change it
 * describes runs in one, so the two commit or roll back together; errors are
 * not caught, because a change that cannot be recorded should not look as if
 * it was. `reason`, `description` and `source` travel inside `new_value`, so
 * the table needs no new columns.
 */
export async function writeAudit(db: AuditDb, input: AuditInput): Promise<void> {
  const cleaned = scrub(input.after ?? {});
  const after = cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) ? (cleaned as Record<string, unknown>) : { value: cleaned };
  const extras = {
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.description ? { description: input.description } : {}),
    ...(input.source ? { source: input.source } : {}),
  };
  await db.audit_logs.create({
    data: {
      user_id: input.userId,
      action: input.action,
      entity: input.entity,
      entity_id: input.entityId,
      old_value: input.before === undefined || input.before === null ? null : JSON.stringify(scrub(input.before)),
      new_value: JSON.stringify({ ...after, ...extras }),
    },
  });
}
