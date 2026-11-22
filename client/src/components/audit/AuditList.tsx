'use client';

import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { auditApi, type AuditEntry, type AuditParams } from '@/api/audit';
import { Empty, Skeleton } from '@/components/employees/parts';

const MODULES = ['Tasks', 'Requests', 'Transfers', 'KPI', 'Leave', 'Users and roles', 'Projects', 'Assets', 'Vendors', 'Reports'];
const label = (action: string) => action.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const show = (value: unknown) =>
  value === null || value === undefined || value === '' ? 'empty' : typeof value === 'object' ? JSON.stringify(value) : String(value);

/** Each changed field with the old value beside the new one. A field in only one side reads as added or removed. */
export function Changes({ before, after }: { before: AuditEntry['before']; after: AuditEntry['after'] }) {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  if (keys.length === 0) return null;
  return (
    <table className="mt-2 w-full text-xs">
      <thead>
        <tr className="text-left uppercase tracking-wide text-slate-400">
          <th className="py-1 pr-3 font-medium">Field</th>
          <th className="py-1 pr-3 font-medium">Before</th>
          <th className="py-1 font-medium">After</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((key) => (
          <tr key={key} className="border-t border-slate-100 align-top">
            <td className="py-1 pr-3 text-slate-500">{key.replace(/_/g, ' ')}</td>
            <td className="break-all py-1 pr-3 text-slate-500">{before && key in before ? show(before[key]) : '-'}</td>
            <td className="break-all py-1 text-slate-900">{after && key in after ? show(after[key]) : '-'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Entry({ entry }: { entry: AuditEntry }) {
  const [open, setOpen] = useState(false);
  const hasChanges = Boolean(entry.before || entry.after);
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-slate-900">
            <span className="font-medium">{entry.actor.name}</span>{' '}
            <span className="text-slate-600">{label(entry.action).toLowerCase()}</span>
            <span className="text-slate-400"> · {entry.module}</span>
          </p>
          {entry.description ? <p className="text-xs text-slate-500">{entry.description}</p> : null}
          {entry.reason ? <p className="text-xs text-slate-500">Reason: {entry.reason}</p> : null}
          {hasChanges ? (
            <button type="button" onClick={() => setOpen(!open)} className="mt-1 text-xs font-medium text-green-700 hover:underline">
              {open ? 'Hide changes' : 'Show changes'}
            </button>
          ) : null}
          {open ? <Changes before={entry.before} after={entry.after} /> : null}
        </div>
        <time className="shrink-0 text-xs text-slate-400" dateTime={entry.at}>
          {new Date(entry.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
        </time>
      </div>
    </li>
  );
}

/**
 * The audit trail for the filters it is given, newest first, with the old and
 * new values one click away. Used for the whole log (with search and filters)
 * and for one record's history (`fixed` carries the entity and id). What the
 * caller may see is decided by the server.
 */
export function AuditList({
  fixed,
  filters,
  searchable = false,
  pageSize = 15,
  title,
}: {
  fixed?: Pick<AuditParams, 'entity' | 'entity_id' | 'department_id' | 'from' | 'to' | 'user_id'>;
  filters?: AuditParams;
  searchable?: boolean;
  pageSize?: number;
  title?: string;
}) {
  const [page, setPage] = useState(1);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [module, setModule] = useState('');
  const [action, setAction] = useState('');
  const [order, setOrder] = useState<'asc' | 'desc'>('desc');

  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);

  const params: AuditParams = {
    ...fixed,
    ...filters,
    ...(q ? { q } : {}),
    ...(module ? { module } : {}),
    ...(action ? { action } : {}),
    order,
    page,
    limit: pageSize,
  };
  const signature = JSON.stringify({ ...params, page: 0 });
  useEffect(() => setPage(1), [signature]);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['audit', params],
    queryFn: () => auditApi.search(params),
    placeholderData: keepPreviousData,
  });
  const actions = useQuery({ queryKey: ['audit', 'actions'], queryFn: auditApi.actions, enabled: searchable, staleTime: 5 * 60_000 });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const select = 'rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm';

  return (
    <div>
      {title ? <h3 className="mb-2 text-sm font-semibold text-slate-900">{title}</h3> : null}
      {searchable ? (
        <div className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <input
            aria-label="Search the audit log"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Person, action, record or value"
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-green-500 lg:col-span-2"
          />
          <select aria-label="Module" className={select} value={module} onChange={(e) => setModule(e.target.value)}>
            <option value="">Every module</option>
            {MODULES.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <select aria-label="Action" className={select} value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">Every action</option>
            {(actions.data ?? []).map((a) => <option key={a} value={a}>{label(a)}</option>)}
          </select>
        </div>
      ) : null}

      {isError ? (
        <Empty>The audit trail could not be loaded.</Empty>
      ) : isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}
        </div>
      ) : !data || data.data.length === 0 ? (
        <Empty>No recorded changes for these filters.</Empty>
      ) : (
        <ul className="divide-y divide-slate-100">{data.data.map((entry) => <Entry key={entry.id} entry={entry} />)}</ul>
      )}

      {data && data.total > 0 ? (
        <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
          <button type="button" className="hover:underline" onClick={() => setOrder(order === 'desc' ? 'asc' : 'desc')}>
            {order === 'desc' ? 'Newest first' : 'Oldest first'}
          </button>
          <div className="flex items-center gap-2">
            <span>{data.total} entries</span>
            {pages > 1 ? (
              <>
                <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
                <span>Page {page} of {pages}</span>
                <Button type="button" size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The history of one record, for a detail page. Renders nothing for a person who may see no entries. */
export function RecordHistory({ entity, entityId, title = 'Change history' }: { entity: string; entityId: string; title?: string }) {
  const { data } = useQuery({
    queryKey: ['audit', 'record', entity, entityId],
    queryFn: () => auditApi.search({ entity, entity_id: entityId, limit: 1 }),
  });
  if (!data || data.total === 0) return null;
  return (
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5">
      <AuditList fixed={{ entity, entity_id: entityId }} title={title} pageSize={10} />
    </section>
  );
}
