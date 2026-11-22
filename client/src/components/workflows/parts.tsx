'use client';

import { useState, type ReactNode } from 'react';
import { Paperclip, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { WorkspaceDocument } from '@/api/workflows';

export const fieldClass = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-green-600';

/** A titled white card, the unit every workflow panel is built from. */
export function Card({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-5 py-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">{title}</h2>
          {hint ? <p className="text-sm text-slate-500">{hint}</p> : null}
        </div>
        {action}
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      {children}
    </label>
  );
}

const TONES: Record<string, string> = {
  DRAFT: 'bg-slate-100 text-slate-700', PLANNED: 'bg-slate-100 text-slate-700', SUBMITTED: 'bg-amber-100 text-amber-800', PENDING: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-green-100 text-green-800', IN_USE: 'bg-green-100 text-green-800', AVAILABLE: 'bg-sky-100 text-sky-800', CONCLUDED: 'bg-green-100 text-green-800',
  RETURNED: 'bg-orange-100 text-orange-800', REJECTED: 'bg-rose-100 text-rose-800', IN_PROGRESS: 'bg-sky-100 text-sky-800', ANALYSIS: 'bg-violet-100 text-violet-800',
  IN_REPAIR: 'bg-orange-100 text-orange-800', RETIRED: 'bg-slate-200 text-slate-700', DISPOSED: 'bg-slate-300 text-slate-700', ARCHIVED: 'bg-slate-200 text-slate-700',
  HIGH: 'bg-rose-100 text-rose-800', CRITICAL: 'bg-rose-200 text-rose-900', MEDIUM: 'bg-amber-100 text-amber-800', LOW: 'bg-slate-100 text-slate-700',
  OPEN: 'bg-rose-100 text-rose-800', MITIGATING: 'bg-amber-100 text-amber-800', RESOLVED: 'bg-green-100 text-green-800', ACCEPTED: 'bg-slate-100 text-slate-700',
};

export const label = (v: string) => v.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

export function StatusPill({ value }: { value: string }) {
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONES[value] ?? 'bg-slate-100 text-slate-700'}`}>{label(value)}</span>;
}

export const money = (v: string | null | undefined) =>
  v === null || v === undefined ? '-' : new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v));

export const when = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-slate-500">{children}</p>;
}

/**
 * A decision box: a comment and the buttons. Rejecting and returning need the
 * comment filled in, mirroring the server, so the button says why it is off.
 */
export function DecisionBox({ busy, actions, onDecide }: {
  busy: boolean;
  actions: { key: string; label: string; needsComment?: boolean; tone?: 'primary' | 'danger' | 'neutral' }[];
  onDecide: (key: string, comment: string) => void;
}) {
  const [comment, setComment] = useState('');
  return (
    <div className="space-y-2">
      <textarea className={fieldClass} rows={2} placeholder="Comment (required to reject or return)" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} />
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <Button
            key={a.key}
            type="button"
            disabled={busy || (a.needsComment && !comment.trim())}
            title={a.needsComment && !comment.trim() ? 'Add a comment first' : undefined}
            variant={a.tone === 'danger' ? 'destructive' : a.tone === 'neutral' ? 'outline' : 'default'}
            className={a.tone === 'primary' || !a.tone ? 'bg-green-700 hover:bg-green-800' : undefined}
            onClick={() => { onDecide(a.key, comment.trim()); setComment(''); }}
          >
            {a.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** Files attached to a record: list, upload and remove. The server decides who may; the controls follow `canUpload`. */
export function DocumentsPanel({ docs, kinds, canUpload, canRemoveOwn, currentUserId, busy, onUpload, onRemove }: {
  docs: WorkspaceDocument[];
  kinds: string[];
  canUpload: boolean;
  canRemoveOwn?: boolean;
  currentUserId?: string;
  busy: boolean;
  onUpload: (v: { file: File; kind: string; note?: string }) => Promise<unknown>;
  onRemove: (id: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState(kinds[0] ?? 'OTHER');
  const [note, setNote] = useState('');
  return (
    <div className="space-y-3">
      {docs.length === 0 ? <Empty>No files yet.</Empty> : (
        <ul className="divide-y divide-slate-100">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                {d.url ? (
                  <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-green-700 hover:underline">
                    <Paperclip size={14} /> <span className="truncate">{d.file_name}</span>
                  </a>
                ) : <span className="font-medium">{d.file_name}</span>}
                <p className="text-xs text-slate-500">{label(d.kind)} · {d.uploaded_by?.full_name ?? 'Unknown'} · {when(d.created_at)}{d.note ? ` · ${d.note}` : ''}</p>
              </div>
              {canUpload || (canRemoveOwn && d.uploaded_by?.id === currentUserId) ? (
                <Button type="button" variant="ghost" size="icon-sm" title="Remove file" disabled={busy} onClick={() => onRemove(d.id)}><Trash2 size={15} /></Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canUpload ? (
        <form
          className="flex flex-wrap items-end gap-2 rounded-lg bg-slate-50 p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!file) return;
            const form = e.currentTarget;
            await onUpload({ file, kind, ...(note.trim() && { note: note.trim() }) });
            setFile(null); setNote(''); form.reset();
          }}
        >
          <Field label="File"><Input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
          <Field label="Kind">
            <select className={fieldClass} value={kind} onChange={(e) => setKind(e.target.value)}>{kinds.map((k) => <option key={k} value={k}>{label(k)}</option>)}</select>
          </Field>
          <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Optional" /></Field>
          <Button type="submit" disabled={!file || busy} className="bg-green-700 hover:bg-green-800">{busy ? 'Uploading...' : 'Upload'}</Button>
        </form>
      ) : null}
    </div>
  );
}
