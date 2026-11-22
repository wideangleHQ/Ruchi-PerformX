'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usersApi } from '@/api/users';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { useLifecycleList } from '@/hooks/useWorkflows';
import { Empty, Field, StatusPill, fieldClass, label, when } from '@/components/workflows/parts';

const OWNED = ['status', 'state', 'department'] as const;
const AVAILABILITIES = ['IN_USE', 'AVAILABLE', 'IN_REPAIR', 'RETIRED', 'DISPOSED'];

/** The asset register: every registered asset, filtered, sorted and paged. Opens the asset's own page. */
export function LifecycleRegister() {
  const { values, set, clear, count } = useUrlFilters(OWNED);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState('created_at');
  const [dir, setDir] = useState<'asc' | 'desc'>('desc');
  const { data: departments = [] } = useQuery({ queryKey: ['departments'], queryFn: () => usersApi.getDepartments() });
  const { data, isLoading, isError } = useLifecycleList({
    page, pageSize: 20, sort, dir, ...(q.trim() && { q: q.trim() }),
    ...(values.status && { availability: values.status }), ...(values.state && { condition: values.state }), ...(values.department && { departmentId: values.department }),
  });
  const reset = <T,>(fn: (v: T) => void) => (v: T) => { fn(v); setPage(1); };
  const sortBy = (key: string) => { if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc'); else { setSort(key); setDir('asc'); } setPage(1); };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
        <div className="min-w-[200px] flex-1"><Field label="Search"><Input value={q} onChange={(e) => reset(setQ)(e.target.value)} placeholder="Tag, name, model or serial" /></Field></div>
        <Field label="Availability"><select className={fieldClass} value={values.status ?? ''} onChange={(e) => reset(() => set({ status: e.target.value }))(undefined)}><option value="">All</option>{AVAILABILITIES.map((a) => <option key={a} value={a}>{label(a)}</option>)}</select></Field>
        <Field label="Condition"><select className={fieldClass} value={values.state ?? ''} onChange={(e) => reset(() => set({ state: e.target.value }))(undefined)}><option value="">All</option>{['NEW', 'GOOD', 'FAIR', 'POOR'].map((a) => <option key={a} value={a}>{label(a)}</option>)}</select></Field>
        <Field label="Department"><select className={fieldClass} value={values.department ?? ''} onChange={(e) => reset(() => set({ department: e.target.value }))(undefined)}><option value="">All</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        {count > 0 || q ? <Button type="button" variant="ghost" onClick={() => { clear(); setQ(''); setPage(1); }}>Clear</Button> : null}
      </div>

      {isLoading ? <Empty>Loading the register...</Empty> : isError ? <Empty>Could not load the register.</Empty> : !data?.items.length ? (
        <Empty>No registered assets match. Open an asset and register it to see it here.</Empty>
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead className="border-b border-gray-200 bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                <tr>
                  <th className="px-4 py-3"><button type="button" onClick={() => sortBy('asset_tag')}>Tag</button></th>
                  <th className="px-4 py-3">Asset</th><th className="px-4 py-3">Category</th><th className="px-4 py-3">Department</th>
                  <th className="px-4 py-3">Status</th><th className="px-4 py-3">Condition</th>
                  <th className="px-4 py-3"><button type="button" onClick={() => sortBy('warranty_until')}>Warranty</button></th>
                  <th className="px-4 py-3"><button type="button" onClick={() => sortBy('next_service_due')}>Next service</button></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {data.items.map((r) => (
                  <tr key={r.asset_id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 font-mono"><Link className="text-green-700 underline" href={`/assets/${r.asset_id}`}>{r.asset_tag}</Link></td>
                    <td className="px-4 py-3">{r.label ?? '-'}{r.make_model ? <span className="block text-xs text-gray-500">{r.make_model}</span> : null}</td>
                    <td className="px-4 py-3">{r.category}</td>
                    <td className="px-4 py-3">{r.department ?? '-'}</td>
                    <td className="px-4 py-3"><StatusPill value={r.availability} /></td>
                    <td className="px-4 py-3"><StatusPill value={r.condition} /></td>
                    <td className="px-4 py-3">{when(r.warranty_until)}</td>
                    <td className="px-4 py-3">{when(r.next_service_due)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between text-sm text-gray-600">
            <span>{data.total} asset{data.total === 1 ? '' : 's'}</span>
            <div className="flex gap-2">
              <Button type="button" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button type="button" variant="outline" disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
