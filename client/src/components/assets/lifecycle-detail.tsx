'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/context/AuthContext';
import { usersApi } from '@/api/users';
import { useAssetLifecycle, useAssetLifecycleActions } from '@/hooks/useWorkflows';
import { RecordHistory } from '@/components/audit/AuditList';
import { Card, DecisionBox, DocumentsPanel, Empty, Field, StatusPill, fieldClass, label, money, when } from '@/components/workflows/parts';

const CONDITIONS = ['NEW', 'GOOD', 'FAIR', 'POOR'];
const EVENT_TEXT: Record<string, string> = {
  REGISTERED: 'Registered', CONDITION_CHANGED: 'Condition changed', AVAILABILITY_CHANGED: 'Availability changed', MAINTENANCE_STARTED: 'Sent for repair',
  MAINTENANCE_FINISHED: 'Repair finished', DEPARTMENT_TRANSFERRED: 'Moved department', RETIRED: 'Retired', DISPOSED: 'Disposed',
  HANDOVER_PENDING: 'Handover started', HANDOVER_COMPLETED: 'Handed over',
};

/** Days until a date, negative when past. Null when there is no date. */
const daysUntil = (iso: string | null) => (iso ? Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000) : null);

function DueFlag({ iso, what }: { iso: string | null; what: string }) {
  const n = daysUntil(iso);
  if (n === null) return <span>-</span>;
  const tone = n < 0 ? 'text-rose-700 font-semibold' : n <= 30 ? 'text-amber-700 font-semibold' : '';
  return <span className={tone}>{when(iso)}{n < 0 ? ` (${what} lapsed)` : n <= 30 ? ` (in ${n} days)` : ''}</span>;
}

/**
 * One asset's record: what it is, who holds it, which department it sits in,
 * its condition and repairs, the approval requests against it, its files and
 * its full history. Custody moves through the existing handover flow and shows
 * up in the timeline; nothing here rewrites an earlier entry.
 */
export function AssetLifecycleDetail({ assetId }: { assetId: string }) {
  const { user } = useAuth();
  const { data, isLoading, isError } = useAssetLifecycle(assetId);
  const act = useAssetLifecycleActions(assetId);
  const { data: departments = [] } = useQuery({ queryKey: ['departments'], queryFn: () => usersApi.getDepartments() });
  const [reg, setReg] = useState({ assetTag: '', category: '', makeModel: '', serialNumber: '', purchaseDate: '', purchaseCost: '', supplier: '', warrantyUntil: '', departmentId: '' });
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [repairNote, setRepairNote] = useState('');
  const [fin, setFin] = useState({ note: '', cost: '', nextServiceDue: '', condition: '' });
  const [req, setReq] = useState({ kind: 'DEPARTMENT_TRANSFER', reason: '', toDepartmentId: '', disposalMethod: '' });

  if (isLoading) return <Empty>Loading asset...</Empty>;
  if (isError || !data) return <Empty>This asset is not available to you.</Empty>;
  const { asset, lifecycle: lc, permissions: p } = data;
  const compact = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== ''));

  return (
    <div className="space-y-6">
      <div>
        <Link href="/assets" className="mb-2 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-green-700"><ArrowLeft size={16} /> All assets</Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-bold text-gray-900">{asset.label}</h1>
          {lc ? <><span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-sm">{lc.asset_tag}</span><StatusPill value={lc.availability} /><StatusPill value={lc.condition} /></> : <StatusPill value="DRAFT" />}
        </div>
        <p className="mt-1 text-gray-500">{label(asset.asset_type)} · held by {data.custodian?.full_name ?? 'unknown'}{data.department?.name ? ` · ${data.department.name}` : ''}</p>
      </div>

      {!lc ? (
        <Card title="Register this asset" hint={p.register ? 'Give it a tag and record what it is. Existing credentials and files are untouched.' : 'This asset has no lifecycle record yet.'}>
          {p.register ? (
            <form className="grid gap-3 sm:grid-cols-3" onSubmit={async (e) => { e.preventDefault(); await act.register.mutateAsync(compact(reg)); }}>
              <Field label="Asset tag *"><Input required maxLength={60} value={reg.assetTag} onChange={(e) => setReg({ ...reg, assetTag: e.target.value })} placeholder="LT-0042" /></Field>
              <Field label="Category *"><Input required maxLength={60} value={reg.category} onChange={(e) => setReg({ ...reg, category: e.target.value })} placeholder="Laptop" /></Field>
              <Field label="Make and model"><Input maxLength={255} value={reg.makeModel} onChange={(e) => setReg({ ...reg, makeModel: e.target.value })} /></Field>
              <Field label="Serial number"><Input maxLength={120} value={reg.serialNumber} onChange={(e) => setReg({ ...reg, serialNumber: e.target.value })} /></Field>
              <Field label="Purchase date"><Input type="date" value={reg.purchaseDate} onChange={(e) => setReg({ ...reg, purchaseDate: e.target.value })} /></Field>
              {p.edit_cost ? <Field label="Purchase cost"><Input type="number" min="0" step="0.01" value={reg.purchaseCost} onChange={(e) => setReg({ ...reg, purchaseCost: e.target.value })} /></Field> : null}
              <Field label="Supplier"><Input maxLength={255} value={reg.supplier} onChange={(e) => setReg({ ...reg, supplier: e.target.value })} /></Field>
              <Field label="Warranty until"><Input type="date" min={reg.purchaseDate || undefined} value={reg.warrantyUntil} onChange={(e) => setReg({ ...reg, warrantyUntil: e.target.value })} /></Field>
              <Field label="Department"><select className={fieldClass} value={reg.departmentId} onChange={(e) => setReg({ ...reg, departmentId: e.target.value })}><option value="">Not set</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
              <div className="flex items-end"><Button type="submit" disabled={act.register.isPending} className="bg-green-700 hover:bg-green-800">Register</Button></div>
            </form>
          ) : null}
        </Card>
      ) : (
        <>
          <Card title="Details">
            <dl className="grid gap-4 text-sm sm:grid-cols-3">
              {([
                ['Category', lc.category], ['Make and model', lc.make_model ?? '-'], ['Serial number', lc.serial_number ?? '-'],
                ['Purchased', when(lc.purchase_date)], ['Purchase cost', money(lc.purchase_cost)], ['Supplier', lc.supplier ?? '-'],
              ] as const).map(([k, v]) => <div key={k}><dt className="text-xs uppercase text-slate-500">{k}</dt><dd>{v}</dd></div>)}
              <div><dt className="text-xs uppercase text-slate-500">Warranty until</dt><dd><DueFlag iso={lc.warranty_until} what="warranty" /></dd></div>
              <div><dt className="text-xs uppercase text-slate-500">Next service due</dt><dd><DueFlag iso={lc.next_service_due} what="service" /></dd></div>
              {lc.disposal_method ? <div><dt className="text-xs uppercase text-slate-500">Disposed by</dt><dd>{lc.disposal_method}</dd></div> : null}
              {lc.specifications ? <div className="sm:col-span-3"><dt className="text-xs uppercase text-slate-500">Specifications</dt><dd className="whitespace-pre-wrap">{lc.specifications}</dd></div> : null}
            </dl>
          </Card>

          {p.edit ? (
            <Card title="Update condition and dates">
              <form className="grid gap-3 sm:grid-cols-4" onSubmit={async (e) => { e.preventDefault(); await act.update.mutateAsync(compact(edit)); setEdit({}); }}>
                <Field label="Condition"><select className={fieldClass} value={edit.condition ?? lc.condition} onChange={(e) => setEdit({ ...edit, condition: e.target.value })}>{CONDITIONS.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
                {lc.availability !== 'IN_REPAIR' ? <Field label="Availability"><select className={fieldClass} value={edit.availability ?? lc.availability} onChange={(e) => setEdit({ ...edit, availability: e.target.value })}><option value="IN_USE">In use</option><option value="AVAILABLE">Available</option></select></Field> : null}
                <Field label="Warranty until"><Input type="date" value={edit.warrantyUntil ?? (lc.warranty_until?.slice(0, 10) ?? '')} onChange={(e) => setEdit({ ...edit, warrantyUntil: e.target.value })} /></Field>
                <Field label="Next service due"><Input type="date" value={edit.nextServiceDue ?? (lc.next_service_due?.slice(0, 10) ?? '')} onChange={(e) => setEdit({ ...edit, nextServiceDue: e.target.value })} /></Field>
                <div className="sm:col-span-4"><Field label="Note for the history"><Input maxLength={1000} value={edit.note ?? ''} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field></div>
                <Button type="submit" disabled={act.update.isPending || Object.keys(edit).length === 0} className="bg-green-700 hover:bg-green-800">Save</Button>
              </form>
            </Card>
          ) : null}

          {p.edit || lc.availability === 'IN_REPAIR' ? (
            <Card title="Maintenance and repair" hint={lc.availability === 'IN_REPAIR' ? 'This asset is in repair.' : 'Send it for repair to keep it out of use until it is back.'}>
              {lc.availability === 'IN_REPAIR' ? (
                p.request || p.edit ? (
                  <form className="grid gap-3 sm:grid-cols-4" onSubmit={async (e) => { e.preventDefault(); await act.finishMaintenance.mutateAsync({ ...(fin.note && { note: fin.note }), ...(fin.cost && { cost: fin.cost }), ...(fin.nextServiceDue && { nextServiceDue: fin.nextServiceDue }), ...(fin.condition && { condition: fin.condition }) }); setFin({ note: '', cost: '', nextServiceDue: '', condition: '' }); }}>
                    <Field label="What was done"><Input maxLength={1000} value={fin.note} onChange={(e) => setFin({ ...fin, note: e.target.value })} /></Field>
                    {p.edit_cost ? <Field label="Repair cost"><Input type="number" min="0" step="0.01" value={fin.cost} onChange={(e) => setFin({ ...fin, cost: e.target.value })} /></Field> : null}
                    <Field label="Next service"><Input type="date" value={fin.nextServiceDue} onChange={(e) => setFin({ ...fin, nextServiceDue: e.target.value })} /></Field>
                    <Field label="Condition now"><select className={fieldClass} value={fin.condition} onChange={(e) => setFin({ ...fin, condition: e.target.value })}><option value="">Unchanged</option>{CONDITIONS.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
                    <Button type="submit" disabled={act.finishMaintenance.isPending} className="bg-green-700 hover:bg-green-800">Back in service</Button>
                  </form>
                ) : null
              ) : (
                <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); await act.startMaintenance.mutateAsync(repairNote); setRepairNote(''); }}>
                  <Input required maxLength={1000} value={repairNote} onChange={(e) => setRepairNote(e.target.value)} placeholder="What is wrong?" />
                  <Button type="submit" variant="outline" disabled={act.startMaintenance.isPending || !repairNote.trim()}>Send for repair</Button>
                </form>
              )}
            </Card>
          ) : null}

          <Card title="Transfer, retire or dispose" hint="These need approval from the MD, EA or PA. Moving it to another person is a handover.">
            {p.request ? (
              <form className="grid gap-3 sm:grid-cols-4" onSubmit={async (e) => { e.preventDefault(); await act.request.mutateAsync({ kind: req.kind, reason: req.reason, ...(req.kind === 'DEPARTMENT_TRANSFER' && { toDepartmentId: req.toDepartmentId }), ...(req.kind === 'DISPOSE' && { disposalMethod: req.disposalMethod }) }); setReq({ ...req, reason: '' }); }}>
                <Field label="Request"><select className={fieldClass} value={req.kind} onChange={(e) => setReq({ ...req, kind: e.target.value })}><option value="DEPARTMENT_TRANSFER">Move to another department</option><option value="RETIRE">Retire</option><option value="DISPOSE">Dispose (retired assets)</option></select></Field>
                {req.kind === 'DEPARTMENT_TRANSFER' ? <Field label="To department"><select required className={fieldClass} value={req.toDepartmentId} onChange={(e) => setReq({ ...req, toDepartmentId: e.target.value })}><option value="">Choose</option>{departments.filter((d) => d.id !== data.department?.id).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field> : null}
                {req.kind === 'DISPOSE' ? <Field label="How"><Input required maxLength={60} value={req.disposalMethod} onChange={(e) => setReq({ ...req, disposalMethod: e.target.value })} placeholder="Sold, scrapped, donated" /></Field> : null}
                <div className="sm:col-span-2"><Field label="Reason"><Input required maxLength={2000} value={req.reason} onChange={(e) => setReq({ ...req, reason: e.target.value })} /></Field></div>
                <Button type="submit" disabled={act.request.isPending} className="bg-green-700 hover:bg-green-800">Send request</Button>
              </form>
            ) : <p className="text-sm text-slate-500">Only the holder and the MD office can raise these.</p>}
            {data.requests.length ? (
              <ul className="mt-4 divide-y divide-slate-100">
                {data.requests.map((r) => (
                  <li key={r.id} className="space-y-2 py-3 text-sm">
                    <p><span className="font-medium">{label(r.kind)}</span> <StatusPill value={r.status} /> · {r.requested_by?.full_name} · {when(r.created_at)}{r.to_department ? ` · to ${r.to_department}` : ''}{r.disposal_method ? ` · ${r.disposal_method}` : ''}</p>
                    <p className="text-slate-600">{r.reason}</p>
                    {r.decided_by ? <p className="text-xs text-slate-500">Decided by {r.decided_by.full_name}{r.decision_comment ? `: ${r.decision_comment}` : ''}</p> : null}
                    {r.status === 'PENDING' && p.decide && r.requested_by?.id !== user?.id ? (
                      <DecisionBox busy={act.decide.isPending} actions={[{ key: 'APPROVE', label: 'Approve' }, { key: 'REJECT', label: 'Reject', needsComment: true, tone: 'danger' }]}
                        onDecide={(key, comment) => act.decide.mutate({ requestId: r.id, decision: key as 'APPROVE' | 'REJECT', ...(comment && { comment }) })} />
                    ) : null}
                    {r.status === 'PENDING' && r.requested_by?.id === user?.id ? <p className="text-xs text-slate-500">Someone else has to approve this.</p> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>
        </>
      )}

      <Card title="History" hint="Custody, department, repairs and condition. Nothing here is edited after the fact.">
        {data.timeline.length === 0 ? <Empty>No history yet.</Empty> : (
          <ol className="space-y-3">
            {data.timeline.map((t) => (
              <li key={t.id} className="border-l-2 border-slate-200 pl-3 text-sm">
                <p><span className="font-semibold">{EVENT_TEXT[t.kind] ?? label(t.kind)}</span>
                  {t.from_user || t.to_user ? ` · ${t.from_user?.full_name ?? 'unassigned'} to ${t.to_user?.full_name ?? 'unassigned'}` : ''}
                  {t.from_department || t.to_department ? ` · ${t.from_department ?? 'none'} to ${t.to_department ?? 'none'}` : ''}
                  {t.cost ? ` · cost ${money(t.cost)}` : ''}</p>
                <p className="text-xs text-slate-500">{t.by?.full_name ?? 'System'} · {when(t.at)}</p>
                {t.note ? <p className="text-slate-700">{t.note}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </Card>

      <Card title="Documents" hint="Invoices, warranty cards, manuals and service records.">
        <DocumentsPanel docs={data.documents} kinds={['INVOICE', 'WARRANTY', 'MANUAL', 'SERVICE_RECORD', 'DISPOSAL', 'OTHER']} canUpload={p.register || p.edit || p.request} canRemoveOwn {...(user?.id && { currentUserId: user.id })}
          busy={act.addDocument.isPending || act.removeDocument.isPending} onUpload={(v) => act.addDocument.mutateAsync(v)} onRemove={(id) => act.removeDocument.mutate(id)} />
      </Card>

      {lc ? <RecordHistory entity="asset_lifecycle" entityId={assetId} title="Change history" /> : null}
    </div>
  );
}
