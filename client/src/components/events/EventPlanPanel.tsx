'use client';

import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { EventPlan } from '@/api/workflows';
import { useEventPlanActions } from '@/hooks/useWorkflows';
import { Card, DecisionBox, DocumentsPanel, Empty, Field, StatusPill, fieldClass, label, money, when } from '@/components/workflows/parts';

const KINDS = ['BILL', 'QUOTATION', 'PROPOSAL', 'OTHER'];
const CATEGORIES = ['Venue', 'Catering', 'Decor', 'AV and tech', 'Travel', 'Marketing', 'Vendors', 'Other'];

/**
 * The budget plan and its approval trail for one event. An event without a plan
 * is a pre-workflow event: it keeps working as before until someone starts a
 * plan, which turns its old estimate into the first line.
 *
 * Who may edit and who may decide is the server's call; the props only decide
 * which controls to show.
 */
export function EventPlanPanel({ eventId, data, canManage, isMd, currentUserId }: {
  eventId: string; data: EventPlan; canManage: boolean; isMd: boolean; currentUserId?: string;
}) {
  const act = useEventPlanActions(eventId);
  const [line, setLine] = useState({ category: CATEGORIES[0]!, description: '', amount: '', vendorName: '' });
  const [comment, setComment] = useState('');
  const [goals, setGoals] = useState<string | null>(null);
  const plan = data.plan;

  if (!plan) {
    return (
      <Card title="Budget plan" hint="This event predates the approval workflow.">
        <p className="text-sm text-slate-600">Start a plan to itemise the budget and send it for approval. Spending is held until the budget is approved.</p>
        {canManage ? (
          <Button className="mt-3 bg-green-700 hover:bg-green-800" disabled={act.start.isPending} onClick={() => act.start.mutate(undefined)}>Start budget plan</Button>
        ) : null}
      </Card>
    );
  }

  const lines = data.lines ?? [];
  const editable = canManage && plan.can_edit_budget;
  const revising = plan.state === 'APPROVED';
  const spend = plan.spending;

  return (
    <div className="space-y-6">
      <Card
        title="Budget plan"
        hint={plan.objectives ?? 'No objectives written yet.'}
        action={<div className="flex items-center gap-2"><StatusPill value={plan.state} /><span className="text-xs text-slate-500">Revision {plan.revision}</span></div>}
      >
        <dl className="grid gap-4 sm:grid-cols-4">
          <div><dt className="text-xs uppercase text-slate-500">Estimated</dt><dd className="text-lg font-bold">{money(plan.estimated_total)}</dd></div>
          <div><dt className="text-xs uppercase text-slate-500">Approved</dt><dd className="text-lg font-bold">{money(plan.approved_budget)}</dd></div>
          <div><dt className="text-xs uppercase text-slate-500">Actual spend</dt><dd className="text-lg font-bold">{money(spend.actual)}</dd></div>
          <div>
            <dt className="text-xs uppercase text-slate-500">Variance</dt>
            <dd className={`text-lg font-bold ${spend.over_budget ? 'text-rose-700' : 'text-slate-900'}`}>{money(spend.variance)}{spend.variance_pct ? ` (${spend.variance_pct}%)` : ''}</dd>
          </div>
        </dl>
        {canManage && plan.can_edit_budget ? (
          <div className="mt-4">
            <Field label="Objectives">
              <textarea className={fieldClass} rows={2} maxLength={4000} value={goals ?? plan.objectives ?? ''} onChange={(e) => setGoals(e.target.value)} />
            </Field>
            {goals !== null && goals !== (plan.objectives ?? '') ? (
              <Button type="button" className="mt-2 bg-green-700 hover:bg-green-800" disabled={act.update.isPending} onClick={async () => { await act.update.mutateAsync({ objectives: goals }); setGoals(null); }}>Save objectives</Button>
            ) : null}
          </div>
        ) : null}
        {plan.state === 'RETURNED' || plan.state === 'REJECTED' ? (
          <p className="mt-3 rounded-lg bg-orange-50 p-3 text-sm text-orange-900">Decision note: {plan.decision_comment}</p>
        ) : null}
        {plan.state !== 'APPROVED' ? <p className="mt-3 text-xs text-slate-500">Expenses cannot be logged until the budget is approved.</p> : null}
      </Card>

      <Card title="Line items" hint="Each line is a cost the event expects, with the vendor if known.">
        {lines.length === 0 ? <Empty>No lines yet. Add the first cost below.</Empty> : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead><tr className="text-xs uppercase text-slate-500"><th className="py-2 pr-3">Category</th><th className="py-2 pr-3">Description</th><th className="py-2 pr-3">Vendor</th><th className="py-2 pr-3 text-right">Amount</th><th /></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 pr-3">{l.category}</td>
                    <td className="py-2 pr-3">{l.description}</td>
                    <td className="py-2 pr-3 text-slate-600">{l.vendor_name ?? '-'}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{money(l.amount)}</td>
                    <td className="py-2 text-right">{editable ? <Button type="button" variant="ghost" size="icon-sm" title="Remove line" onClick={() => act.removeLine.mutate(l.id)}><Trash2 size={15} /></Button> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.by_category && data.by_category.length > 1 ? (
          <p className="mt-3 text-xs text-slate-500">By category: {data.by_category.map((c) => `${c.category} ${money(c.amount)}`).join(' · ')}</p>
        ) : null}
        {editable ? (
          <form
            className="mt-4 grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-5"
            onSubmit={async (e) => {
              e.preventDefault();
              await act.addLine.mutateAsync({ category: line.category, description: line.description, amount: line.amount, ...(line.vendorName && { vendorName: line.vendorName }) });
              setLine({ ...line, description: '', amount: '', vendorName: '' });
            }}
          >
            <Field label="Category"><select className={fieldClass} value={line.category} onChange={(e) => setLine({ ...line, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Description"><Input required maxLength={255} value={line.description} onChange={(e) => setLine({ ...line, description: e.target.value })} /></Field>
            <Field label="Vendor"><Input maxLength={255} value={line.vendorName} onChange={(e) => setLine({ ...line, vendorName: e.target.value })} placeholder="Optional" /></Field>
            <Field label="Amount"><Input required type="number" min="0.01" step="0.01" value={line.amount} onChange={(e) => setLine({ ...line, amount: e.target.value })} /></Field>
            <div className="flex items-end"><Button type="submit" disabled={act.addLine.isPending} className="bg-green-700 hover:bg-green-800">Add line</Button></div>
          </form>
        ) : null}
        {canManage && !plan.can_edit_budget && plan.state === 'SUBMITTED' ? <p className="mt-3 text-xs text-slate-500">Locked while the MD reviews it.</p> : null}
      </Card>

      {canManage && (plan.can_edit_budget || revising) ? (
        <Card title={revising ? 'Request a budget change' : 'Send for approval'} hint={revising ? 'Changing an approved budget goes back to the MD. Say why.' : 'Once sent, the lines are locked until it is decided.'}>
          {revising ? <textarea className={fieldClass} rows={2} value={comment} maxLength={2000} placeholder="Why does the budget need to change?" onChange={(e) => setComment(e.target.value)} /> : null}
          <Button
            className="mt-2 bg-green-700 hover:bg-green-800"
            disabled={act.submit.isPending || lines.length === 0 || (revising && !comment.trim())}
            title={lines.length === 0 ? 'Add at least one line' : undefined}
            onClick={() => { act.submit.mutate(revising ? comment.trim() : undefined); setComment(''); }}
          >
            {revising ? 'Submit change request' : 'Submit for approval'}
          </Button>
          {revising ? <p className="mt-2 text-xs text-slate-500">Edit the lines above to draft the change. Spending stays capped at the approved {money(plan.approved_budget)} until it is approved.</p> : null}
        </Card>
      ) : null}

      {isMd && plan.state === 'SUBMITTED' ? (
        <Card title="Your decision" hint={`Revision ${plan.revision}, ${money(plan.estimated_total)} requested.`}>
          <DecisionBox
            busy={act.decide.isPending}
            actions={[
              { key: 'APPROVE', label: 'Approve' },
              { key: 'RETURN', label: 'Return for correction', needsComment: true, tone: 'neutral' },
              { key: 'REJECT', label: 'Reject', needsComment: true, tone: 'danger' },
            ]}
            onDecide={(key, c) => act.decide.mutate({ action: key as 'APPROVE' | 'RETURN' | 'REJECT', ...(c && { comment: c }) })}
          />
        </Card>
      ) : null}

      <Card title="Approval history" hint="Every submission and decision, newest first.">
        {!data.approvals?.length ? <Empty>Nothing submitted yet.</Empty> : (
          <ol className="space-y-3">
            {data.approvals.map((a) => (
              <li key={a.id} className="border-l-2 border-slate-200 pl-3 text-sm">
                <p><span className="font-semibold">{label(a.action)}</span> by {a.by_id_user?.full_name ?? 'Unknown'} · {money(a.budget_total)} · revision {a.revision}</p>
                <p className="text-xs text-slate-500">{when(a.created_at)}</p>
                {a.comment ? <p className="mt-1 text-slate-700">{a.comment}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </Card>

      <Card title="Bills, quotations and documents">
        <DocumentsPanel
          docs={data.documents ?? []} kinds={KINDS} canUpload={canManage} canRemoveOwn currentUserId={currentUserId}
          busy={act.addDocument.isPending || act.removeDocument.isPending}
          onUpload={(v) => act.addDocument.mutateAsync(v)} onRemove={(id) => act.removeDocument.mutate(id)}
        />
      </Card>
    </div>
  );
}
