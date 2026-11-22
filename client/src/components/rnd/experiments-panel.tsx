'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/context/AuthContext';
import { projectsApi } from '@/api/projects';
import type { ExperimentRow, ExperimentStage } from '@/api/workflows';
import {
  useAddExperimentUpdate, useCreateExperiment, useExperiment, useExperimentDocument, useExperiments, useMoveStage,
  useRemoveExperimentDocument, useReviewExperiment, useSetExperimentMembers, useSubmitExperiment, useUpdateExperiment,
} from '@/hooks/useWorkflows';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { EmployeePicker } from '@/components/EmployeePicker';
import { RecordHistory } from '@/components/audit/AuditList';
import { Card, DecisionBox, DocumentsPanel, Empty, Field, StatusPill, fieldClass, label, when } from '@/components/workflows/parts';

const STAGES: ExperimentStage[] = ['PLANNED', 'IN_PROGRESS', 'ANALYSIS', 'CONCLUDED', 'ARCHIVED'];
const FILTER_KEYS = ['status', 'priority', 'state', 'employee'] as const;
const PAGE = 20;

/** The experiment board for the R&D page: a filtered list that opens one experiment in a side sheet. `?experiment=<id>` deep links straight to it. */
export function ExperimentsPanel() {
  const params = useSearchParams();
  const { values, set, clear, count } = useUrlFilters(FILTER_KEYS);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(params?.get('experiment') ?? null);

  const { data, isLoading, isError, refetch } = useExperiments({
    page, limit: PAGE, ...(q.trim() && { q: q.trim() }),
    ...(values.status && { stage: values.status }), ...(values.priority && { priority: values.priority }),
    ...(values.state && { review_state: values.state }), ...(values.employee && { owner_id: values.employee }),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="min-w-[200px] flex-1"><Field label="Search"><Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Title, objective or hypothesis" /></Field></div>
        <Field label="Stage"><select className={fieldClass} value={values.status ?? ''} onChange={(e) => { set({ status: e.target.value }); setPage(1); }}><option value="">All</option>{STAGES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></Field>
        <Field label="Priority"><select className={fieldClass} value={values.priority ?? ''} onChange={(e) => { set({ priority: e.target.value }); setPage(1); }}><option value="">All</option>{['LOW', 'MEDIUM', 'HIGH'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></Field>
        <Field label="Review"><select className={fieldClass} value={values.state ?? ''} onChange={(e) => { set({ state: e.target.value }); setPage(1); }}><option value="">All</option>{['DRAFT', 'SUBMITTED', 'APPROVED', 'RETURNED', 'REJECTED'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></Field>
        {count > 0 || q ? <Button type="button" variant="ghost" onClick={() => { clear(); setQ(''); setPage(1); }}>Clear</Button> : null}
        <Button type="button" className="ml-auto gap-2 bg-green-700 hover:bg-green-800" onClick={() => setCreating(true)}><Plus size={16} /> New experiment</Button>
      </div>

      {isLoading ? <Empty>Loading experiments...</Empty> : isError ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">Could not load experiments. <button className="underline" onClick={() => void refetch()}>Retry</button></div>
      ) : !data?.data.length ? <Empty>No experiments match. Start one with the button above.</Empty> : (
        <>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.data.map((row) => <ExperimentCard key={row.id} row={row} onOpen={() => setOpenId(row.id)} />)}
          </div>
          <div className="flex items-center justify-between text-sm text-slate-600">
            <span>{data.total} experiment{data.total === 1 ? '' : 's'}</span>
            <div className="flex gap-2">
              <Button type="button" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <Button type="button" variant="outline" disabled={!data.hasMore} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          </div>
        </>
      )}

      {creating ? <CreateDialog onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setOpenId(id); }} /> : null}
      {openId ? <ExperimentSheet id={openId} onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}

function ExperimentCard({ row, onOpen }: { row: ExperimentRow; onOpen: () => void }) {
  const overdue = row.due_date && new Date(row.due_date) < new Date() && !['CONCLUDED', 'ARCHIVED'].includes(row.stage);
  return (
    <button type="button" onClick={onOpen} className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-green-600">
      <div className="flex flex-wrap items-center gap-2"><StatusPill value={row.stage} /><StatusPill value={row.review_state} /><StatusPill value={row.priority} /></div>
      <h3 className="mt-2 font-semibold text-slate-900">{row.title}</h3>
      <p className="mt-1 line-clamp-2 text-sm text-slate-600">{row.objective}</p>
      <p className="mt-3 text-xs text-slate-500">{row.project?.title ?? 'Project'} · {row.owner?.full_name ?? 'Owner'}</p>
      <p className={`text-xs ${overdue ? 'font-semibold text-rose-700' : 'text-slate-500'}`}>Due {when(row.due_date)}{overdue ? ' (overdue)' : ''}</p>
    </button>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { user } = useAuth();
  const create = useCreateExperiment();
  const { data: projects = [] } = useQuery({ queryKey: ['rnd-projects'], queryFn: () => projectsApi.getProjects({}) });
  const rndProjects = useMemo(() => projects.filter((p) => p.is_rnd), [projects]);
  const [f, setF] = useState({ projectId: '', title: '', objective: '', hypothesis: '', expectedOutcome: '', priority: 'MEDIUM', ownerId: user?.id ?? '', startDate: '', dueDate: '' });
  const [members, setMembers] = useState<string[]>([]);
  const [picker, setPicker] = useState('');
  const text = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <form
        className="max-h-[90vh] w-full max-w-2xl space-y-3 overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl"
        onSubmit={async (e) => {
          e.preventDefault();
          const created = await create.mutateAsync({
            projectId: f.projectId, title: f.title, objective: f.objective, hypothesis: f.hypothesis, expectedOutcome: f.expectedOutcome,
            priority: f.priority, ownerId: f.ownerId, ...(members.length && { memberIds: members }),
            ...(f.startDate && { startDate: f.startDate }), ...(f.dueDate && { dueDate: f.dueDate }),
          });
          onCreated(created.id);
        }}
      >
        <div className="flex items-center justify-between"><h2 className="text-lg font-bold">New experiment</h2><Button type="button" variant="ghost" size="icon-sm" onClick={onClose}><X size={16} /></Button></div>
        <Field label="R&D project *">
          <select required className={fieldClass} {...text('projectId')}><option value="">Choose a project</option>{rndProjects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
        </Field>
        {rndProjects.length === 0 ? <p className="text-xs text-amber-700">There is no R&D project yet. Mark a project as R&D from its edit page first.</p> : null}
        <Field label="Title *"><Input required maxLength={255} {...text('title')} /></Field>
        <Field label="Objective *"><textarea required className={fieldClass} rows={2} maxLength={4000} {...text('objective')} /></Field>
        <Field label="Hypothesis *"><textarea required className={fieldClass} rows={2} maxLength={4000} {...text('hypothesis')} /></Field>
        <Field label="Expected outcome *"><textarea required className={fieldClass} rows={2} maxLength={4000} {...text('expectedOutcome')} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Priority"><select className={fieldClass} {...text('priority')}>{['LOW', 'MEDIUM', 'HIGH'].map((p) => <option key={p} value={p}>{label(p)}</option>)}</select></Field>
          <Field label="Start"><Input type="date" {...text('startDate')} /></Field>
          <Field label="Due"><Input type="date" min={f.startDate || undefined} {...text('dueDate')} /></Field>
        </div>
        <Field label="Owner *"><EmployeePicker value={f.ownerId} onChange={(id) => setF({ ...f, ownerId: id })} {...(user && f.ownerId === user.id && { label: 'Myself' })} /></Field>
        <Field label="Team members">
          <EmployeePicker value={picker} excludeIds={[f.ownerId, ...members]} placeholder="Add a person..." onChange={(id) => { if (id) { setMembers([...members, id]); setPicker(''); } }} />
          <p className="mt-1 text-xs text-slate-500">{members.length} added. They must be on the R&D roster.</p>
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" className="bg-green-700 hover:bg-green-800" disabled={create.isPending || !f.ownerId || !f.projectId}>{create.isPending ? 'Starting...' : 'Start experiment'}</Button>
        </div>
      </form>
    </div>
  );
}

function ExperimentSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { user } = useAuth();
  const { data: exp, isLoading, isError } = useExperiment(id);
  const update = useUpdateExperiment(id);
  const move = useMoveStage(id);
  const addUpdate = useAddExperimentUpdate(id);
  const setMembers = useSetExperimentMembers(id);
  const submit = useSubmitExperiment(id);
  const review = useReviewExperiment(id);
  const addDoc = useExperimentDocument(id);
  const removeDoc = useRemoveExperimentDocument(id);
  const [draft, setDraft] = useState<{ findings: string; observations: string; conclusion: string } | null>(null);
  const [note, setNote] = useState('');
  const [newMember, setNewMember] = useState('');

  const write = draft ?? { findings: exp?.findings ?? '', observations: exp?.observations ?? '', conclusion: exp?.conclusion ?? '' };
  const isMember = !!exp?.members.some((m) => m.user_id === user?.id);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40">
      <div className="absolute right-0 top-0 flex h-full w-full max-w-2xl flex-col overflow-hidden bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">{exp?.title ?? 'Experiment'}</h2>
            {exp ? <p className="text-sm text-slate-500">{exp.project?.title} · owned by {exp.owner?.full_name} · updated {when(exp.updated_at)}</p> : null}
          </div>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close"><X size={18} /></Button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto bg-slate-50 p-5">
          {isLoading ? <Empty>Loading...</Empty> : isError || !exp ? <Empty>This experiment is not available to you.</Empty> : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill value={exp.stage} /><StatusPill value={exp.review_state} /><StatusPill value={exp.priority} />
                {exp.permissions.edit_plan ? (
                  <select className="ml-auto rounded-lg border border-slate-200 bg-white px-2 py-1 text-sm" value="" disabled={move.isPending} onChange={(e) => e.target.value && move.mutate({ stage: e.target.value as ExperimentStage })}>
                    <option value="">Move to stage...</option>
                    {STAGES.filter((s) => s !== exp.stage).map((s) => <option key={s} value={s}>{label(s)}</option>)}
                  </select>
                ) : null}
              </div>

              <Card title="Plan">
                <dl className="space-y-3 text-sm">
                  {([['Objective', exp.objective], ['Hypothesis', exp.hypothesis], ['Expected outcome', exp.expected_outcome]] as const).map(([k, v]) => (
                    <div key={k}><dt className="text-xs font-semibold uppercase text-slate-500">{k}</dt><dd className="whitespace-pre-wrap text-slate-800">{v}</dd></div>
                  ))}
                  <div className="text-slate-600">{when(exp.start_date)} to {when(exp.due_date)}</div>
                </dl>
              </Card>

              <Card title="Findings and conclusion" hint={exp.permissions.edit_write_up ? 'Needed before this can go for review.' : 'Locked while under review or after approval.'}>
                {(['findings', 'observations', 'conclusion'] as const).map((k) => (
                  <Field key={k} label={label(k)}>
                    <textarea className={`${fieldClass} mb-3`} rows={3} maxLength={8000} readOnly={!exp.permissions.edit_write_up} value={write[k]} onChange={(e) => setDraft({ ...write, [k]: e.target.value })} />
                  </Field>
                ))}
                {exp.permissions.edit_write_up && draft ? (
                  <Button type="button" className="bg-green-700 hover:bg-green-800" disabled={update.isPending} onClick={async () => { await update.mutateAsync(draft); setDraft(null); }}>Save write-up</Button>
                ) : null}
              </Card>

              <Card title="Review" hint="Concluding an experiment needs an approved write-up.">
                {exp.review_comment ? <p className="mb-3 rounded-lg bg-orange-50 p-3 text-sm text-orange-900">Reviewer ({exp.reviewed_by?.full_name ?? 'reviewer'}): {exp.review_comment}</p> : null}
                {exp.permissions.submit ? <Button type="button" className="bg-green-700 hover:bg-green-800" disabled={submit.isPending} onClick={() => submit.mutate(undefined)}>Submit for review</Button> : null}
                {exp.permissions.review ? (
                  <DecisionBox busy={review.isPending} actions={[{ key: 'APPROVE', label: 'Approve' }, { key: 'RETURN', label: 'Return for changes', needsComment: true, tone: 'neutral' }, { key: 'REJECT', label: 'Reject', needsComment: true, tone: 'danger' }]}
                    onDecide={(key, comment) => review.mutate({ action: key as 'APPROVE' | 'RETURN' | 'REJECT', ...(comment && { comment }) })} />
                ) : null}
                {!exp.permissions.submit && !exp.permissions.review ? <p className="text-sm text-slate-500">{exp.review_state === 'SUBMITTED' ? 'Waiting for the MD office.' : label(exp.review_state)}</p> : null}
              </Card>

              <Card title="Progress log">
                {exp.permissions.edit_plan || isMember ? (
                  <form className="mb-3 flex gap-2" onSubmit={async (e) => { e.preventDefault(); await addUpdate.mutateAsync(note); setNote(''); }}>
                    <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} placeholder="What happened today?" required />
                    <Button type="submit" disabled={addUpdate.isPending || !note.trim()} className="bg-green-700 hover:bg-green-800">Log</Button>
                  </form>
                ) : null}
                {exp.updates.length === 0 ? <Empty>Nothing logged yet.</Empty> : (
                  <ol className="space-y-3">{exp.updates.map((u) => (
                    <li key={u.id} className="border-l-2 border-slate-200 pl-3 text-sm"><p className="text-xs text-slate-500">{u.author_id_user?.full_name ?? 'Someone'} · {when(u.created_at)} · {label(u.kind)}</p><p className="whitespace-pre-wrap text-slate-800">{u.note}</p></li>
                  ))}</ol>
                )}
              </Card>

              <Card title="Team">
                <div className="flex flex-wrap gap-2">
                  {exp.members.length === 0 ? <span className="text-sm text-slate-500">Only the owner so far.</span> : exp.members.map((m) => (
                    <span key={m.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-sm">
                      {m.user_id_user?.full_name ?? 'Unknown'}
                      {exp.permissions.edit_plan ? <button type="button" aria-label="Remove member" onClick={() => setMembers.mutate(exp.members.filter((x) => x.user_id !== m.user_id).map((x) => x.user_id))}><X size={12} /></button> : null}
                    </span>
                  ))}
                </div>
                {exp.permissions.edit_plan ? (
                  <div className="mt-3"><EmployeePicker value={newMember} excludeIds={[exp.owner_id, ...exp.members.map((m) => m.user_id)]} placeholder="Add a member..." onChange={(uid) => { if (uid) { setMembers.mutate([...exp.members.map((m) => m.user_id), uid]); setNewMember(''); } }} /></div>
                ) : null}
              </Card>

              <Card title="Documents" hint="Protocols, data and reports for this experiment.">
                <DocumentsPanel docs={exp.documents} kinds={['REPORT', 'DATA', 'PROTOCOL', 'REFERENCE', 'OTHER']} canUpload={exp.permissions.edit_plan || isMember} {...(user?.id && { currentUserId: user.id })} canRemoveOwn busy={addDoc.isPending || removeDoc.isPending} onUpload={(v) => addDoc.mutateAsync(v)} onRemove={(d) => removeDoc.mutate(d)} />
              </Card>

              <RecordHistory entity="rnd_experiments" entityId={exp.id} title="Experiment history" />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
