'use client';

import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/context/AuthContext';
import { EmployeePicker } from '@/components/EmployeePicker';
import { useProjectPlanning, useProjectPlanningActions } from '@/hooks/useWorkflows';
import { Card, DocumentsPanel, Empty, Field, StatusPill, fieldClass, label, money, when } from '@/components/workflows/parts';

const RESOURCE_KINDS = ['PERSON', 'EQUIPMENT', 'MATERIAL', 'SERVICE', 'OTHER'];
const RISK_KINDS = ['RISK', 'BLOCKER', 'DEPENDENCY'];
const RISK_STATUSES = ['OPEN', 'MITIGATING', 'RESOLVED', 'ACCEPTED'];

/**
 * Budget, resources, risks and documents for one project. The lead plans; the
 * MD, EA and PA release money and allocate resources, so those two columns are
 * editable only for them and read-only for everyone else.
 */
export function PlanningPanel({ projectId }: { projectId: string }) {
  const { user } = useAuth();
  const { data, isLoading, isError, error } = useProjectPlanning(projectId);
  const act = useProjectPlanningActions(projectId);
  const [line, setLine] = useState({ category: '', description: '', plannedAmount: '' });
  const [res, setRes] = useState({ kind: 'EQUIPMENT', name: '', plannedQty: '1', userId: '' });
  const [risk, setRisk] = useState({ kind: 'RISK', title: '', severity: 'MEDIUM', mitigation: '' });

  if (isLoading) return <Empty>Loading planning...</Empty>;
  if (isError || !data) {
    const forbidden = (error as { response?: { status?: number } } | null)?.response?.status === 403;
    return <Empty>{forbidden ? 'Budget, resources and risks are visible to the project team and the MD office.' : 'Could not load planning.'}</Empty>;
  }

  const { budget, resources, risks, permissions, locked } = data;
  const canPlan = permissions.plan && !locked;
  const t = budget.totals;

  return (
    <div className="space-y-6">
      {locked ? <p className="rounded-lg bg-slate-100 p-3 text-sm text-slate-700">This project is closed, so planning is read-only.</p> : null}

      <Card title="Budget" hint="Planned is what the lead asks for. Allocated is what the MD office releases. Spent is what has been used.">
        <dl className="grid gap-4 sm:grid-cols-5">
          {([['Planned', t.planned], ['Allocated', t.allocated], ['Spent', t.spent], ['Not yet allocated', t.unallocated], ['Remaining', t.remaining]] as const).map(([k, v]) => (
            <div key={k}><dt className="text-xs uppercase text-slate-500">{k}</dt><dd className="text-lg font-bold tabular-nums">{money(v)}</dd></div>
          ))}
        </dl>
        {budget.lines.length === 0 ? <Empty>No budget lines yet.</Empty> : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead><tr className="text-xs uppercase text-slate-500"><th className="py-2 pr-3">Category</th><th className="py-2 pr-3">Description</th><th className="py-2 pr-3 text-right">Planned</th><th className="py-2 pr-3 text-right">Allocated</th><th className="py-2 pr-3 text-right">Spent</th><th /></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {budget.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 pr-3">{l.category}</td>
                    <td className="py-2 pr-3">{l.description}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{money(l.planned_amount)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{permissions.release_money && !locked ? <MoneyCell value={l.allocated_amount} onSave={(v) => act.updateLine.mutate({ lineId: l.id, body: { allocatedAmount: v } })} /> : money(l.allocated_amount)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{permissions.release_money && !locked ? <MoneyCell value={l.spent_amount} onSave={(v) => act.updateLine.mutate({ lineId: l.id, body: { spentAmount: v } })} /> : money(l.spent_amount)}</td>
                    <td className="py-2 text-right">{canPlan ? <Button type="button" variant="ghost" size="icon-sm" title="Remove line" onClick={() => act.removeLine.mutate(l.id)}><Trash2 size={15} /></Button> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canPlan ? (
          <form className="mt-4 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-4" onSubmit={async (e) => { e.preventDefault(); await act.addLine.mutateAsync(line); setLine({ category: '', description: '', plannedAmount: '' }); }}>
            <Field label="Category"><Input required maxLength={60} value={line.category} onChange={(e) => setLine({ ...line, category: e.target.value })} placeholder="Equipment" /></Field>
            <Field label="Description"><Input required maxLength={255} value={line.description} onChange={(e) => setLine({ ...line, description: e.target.value })} /></Field>
            <Field label="Planned amount"><Input required type="number" min="0.01" step="0.01" value={line.plannedAmount} onChange={(e) => setLine({ ...line, plannedAmount: e.target.value })} /></Field>
            <div className="flex items-end"><Button type="submit" disabled={act.addLine.isPending} className="bg-green-700 hover:bg-green-800">Add line</Button></div>
          </form>
        ) : null}
      </Card>

      <Card title="Resources" hint={resources.short ? `${resources.short} resource${resources.short === 1 ? '' : 's'} not fully allocated.` : 'People, equipment and services the project needs.'}>
        {resources.items.length === 0 ? <Empty>No resources planned.</Empty> : (
          <table className="min-w-full text-left text-sm">
            <thead><tr className="text-xs uppercase text-slate-500"><th className="py-2 pr-3">Kind</th><th className="py-2 pr-3">Resource</th><th className="py-2 pr-3">Needed</th><th className="py-2 pr-3">Allocated</th><th className="py-2 pr-3">Window</th><th /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {resources.items.map((r) => (
                <tr key={r.id}>
                  <td className="py-2 pr-3">{label(r.kind)}</td>
                  <td className="py-2 pr-3">{r.user_id_user?.full_name ?? r.name}</td>
                  <td className="py-2 pr-3 tabular-nums">{r.planned_qty} {r.unit}</td>
                  <td className="py-2 pr-3 tabular-nums">{permissions.release_money && !locked ? <MoneyCell value={r.allocated_qty} onSave={(v) => act.updateResource.mutate({ resourceId: r.id, body: { allocatedQty: v } })} /> : r.allocated_qty}</td>
                  <td className="py-2 pr-3 text-slate-600">{when(r.needed_from)} to {when(r.needed_to)}</td>
                  <td className="py-2 text-right">{canPlan ? <Button type="button" variant="ghost" size="icon-sm" title="Remove" onClick={() => act.removeResource.mutate(r.id)}><Trash2 size={15} /></Button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canPlan ? (
          <form className="mt-4 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-5" onSubmit={async (e) => { e.preventDefault(); await act.addResource.mutateAsync({ kind: res.kind, name: res.name || 'Team member', plannedQty: res.plannedQty, ...(res.userId && { userId: res.userId }) }); setRes({ ...res, name: '', userId: '' }); }}>
            <Field label="Kind"><select className={fieldClass} value={res.kind} onChange={(e) => setRes({ ...res, kind: e.target.value })}>{RESOURCE_KINDS.map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
            {res.kind === 'PERSON'
              ? <Field label="Person"><EmployeePicker value={res.userId} onChange={(id, u) => setRes({ ...res, userId: id, name: u?.fullName ?? res.name })} /></Field>
              : <Field label="Name"><Input required maxLength={255} value={res.name} onChange={(e) => setRes({ ...res, name: e.target.value })} /></Field>}
            <Field label="Quantity"><Input required type="number" min="0.01" step="0.01" value={res.plannedQty} onChange={(e) => setRes({ ...res, plannedQty: e.target.value })} /></Field>
            <div className="flex items-end sm:col-span-2"><Button type="submit" disabled={act.addResource.isPending || (res.kind === 'PERSON' && !res.userId)} className="bg-green-700 hover:bg-green-800">Add resource</Button></div>
          </form>
        ) : null}
      </Card>

      <Card title="Risks, blockers and dependencies" hint={`${risks.open} open${risks.blockers_open ? `, ${risks.blockers_open} blocking` : ''}.`}>
        {risks.items.length === 0 ? <Empty>Nothing raised.</Empty> : (
          <ul className="divide-y divide-slate-100">
            {risks.items.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-900">{r.title}</p>
                  <p className="text-xs text-slate-500">{label(r.kind)} · <StatusPill value={r.severity} /> · {r.owner_id_user?.full_name ?? 'No owner'}{r.due_date ? ` · due ${when(r.due_date)}` : ''}</p>
                  {r.mitigation ? <p className="mt-1 text-slate-700">{r.mitigation}</p> : null}
                </div>
                {locked ? <StatusPill value={r.status} /> : (
                  <select className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm" value={r.status} disabled={act.updateRisk.isPending}
                    onChange={(e) => {
                      const status = e.target.value;
                      const how = status === 'RESOLVED' && !r.mitigation ? window.prompt('How was it resolved?') : undefined;
                      if (status === 'RESOLVED' && !r.mitigation && !how) return;
                      act.updateRisk.mutate({ riskId: r.id, body: { status, ...(how && { mitigation: how }) } });
                    }}>
                    {RISK_STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
                  </select>
                )}
              </li>
            ))}
          </ul>
        )}
        {!locked ? (
          <form className="mt-4 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-5" onSubmit={async (e) => { e.preventDefault(); await act.addRisk.mutateAsync({ kind: risk.kind, title: risk.title, severity: risk.severity, ...(risk.mitigation && { mitigation: risk.mitigation }) }); setRisk({ ...risk, title: '', mitigation: '' }); }}>
            <Field label="Type"><select className={fieldClass} value={risk.kind} onChange={(e) => setRisk({ ...risk, kind: e.target.value })}>{RISK_KINDS.map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
            <Field label="Title"><Input required maxLength={255} value={risk.title} onChange={(e) => setRisk({ ...risk, title: e.target.value })} /></Field>
            <Field label="Severity"><select className={fieldClass} value={risk.severity} onChange={(e) => setRisk({ ...risk, severity: e.target.value })}>{['LOW', 'MEDIUM', 'HIGH'].map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
            <Field label="Mitigation"><Input maxLength={4000} value={risk.mitigation} onChange={(e) => setRisk({ ...risk, mitigation: e.target.value })} placeholder="Optional" /></Field>
            <div className="flex items-end"><Button type="submit" disabled={act.addRisk.isPending} className="bg-green-700 hover:bg-green-800">Raise</Button></div>
          </form>
        ) : null}
      </Card>

      <Card title="Documents" hint="Plans, contracts and reports for this project.">
        <DocumentsPanel docs={data.documents} kinds={['PLAN', 'CONTRACT', 'REPORT', 'REFERENCE', 'OTHER']} canUpload={!locked} canRemoveOwn {...(user?.id && { currentUserId: user.id })}
          busy={act.addDocument.isPending || act.removeDocument.isPending} onUpload={(v) => act.addDocument.mutateAsync(v)} onRemove={(id) => act.removeDocument.mutate(id)} />
      </Card>
    </div>
  );
}

/** A number that saves when you leave the box or press Enter, and only if it changed. */
function MoneyCell({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { if (v !== value && v !== '') onSave(v); };
  return <input aria-label="Amount" type="number" min="0" step="0.01" className="w-28 rounded border border-slate-200 px-2 py-1 text-right text-sm" value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />;
}
