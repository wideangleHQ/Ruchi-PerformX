import type { ReactNode } from 'react';
import Link from 'next/link';

export const ROLE_LABELS: Record<string, string> = {
  MD: 'MD',
  EA: 'Executive Assistant',
  PA: 'Personal Assistant',
  HOD: 'Head of Department',
  DEPARTMENT_CONTROLLER: 'Department Controller',
  PURCHASE_HEAD: 'Purchase Head',
  EMPLOYEE: 'Employee',
  ADMIN: 'Admin',
  HR: 'HR',
  VENDOR: 'Vendor',
};

/** There is no photo column, so the avatar is the initials, never a stock image. */
export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: size * 0.38 }}
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-green-50 font-semibold text-green-800"
    >
      {initials || '?'}
    </span>
  );
}

/** A large number with a quiet label. `value` null means unavailable, which is not zero. */
export function Metric({
  label,
  value,
  hint,
  loading,
  href,
}: {
  label: string;
  value: ReactNode | null;
  hint?: string;
  loading?: boolean;
  /** Where the number opens. A metric that looks clickable has to go somewhere. */
  href?: string;
}) {
  const card = (
    <div className={`rounded-2xl border border-slate-200 bg-white p-5 transition-shadow hover:shadow-sm ${href ? 'hover:border-green-300' : ''}`}>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      {loading ? (
        <div className="mt-3 h-9 w-20 animate-pulse rounded-md bg-slate-100" />
      ) : value === null ? (
        <p className="mt-2 text-lg font-medium text-slate-400">Not available</p>
      ) : (
        <p className="mt-1 text-4xl font-semibold tracking-tight text-slate-900">{value}</p>
      )}
      {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
  return href ? <Link href={href} className="block">{card}</Link> : card;
}

export function Panel({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">{children}</p>;
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-md bg-slate-100 ${className}`} />;
}
