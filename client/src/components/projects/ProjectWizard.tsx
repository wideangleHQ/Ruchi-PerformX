'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Check, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { projectsApi, type CreateProjectPayload } from '@/api/projects';
import { projectPlanningApi } from '@/api/workflows';
import { usersApi } from '@/api/users';
import { createProjectSchema } from '@/lib/projectValidation';
import { apiMessage } from '@/hooks/useWorkflows';
import { EmployeePicker } from '@/components/EmployeePicker';
import { Field, fieldClass, label, money } from '@/components/workflows/parts';

const STEPS = ['Basics', 'Ownership and team', 'Milestones', 'Tasks', 'Resources and budget', 'Risks', 'Review'] as const;

interface Draft {
  title: string; project_type: string; category: string; priority: CreateProjectPayload['priority'];
  objective: string; description: string; start_date: string; deadline: string;
  department_id: string; co_lead_id: string; members: { id: string; name: string }[];
  milestones: { name: string; due_date: string; description: string }[];
  tasks: { title: string; due_date: string }[];
  budget: { category: string; description: string; plannedAmount: string }[];
  resources: { kind: string; name: string; plannedQty: string }[];
  risks: { kind: string; title: string; severity: string; mitigation: string }[];
}

const EMPTY: Draft = {
  title: '', project_type: '', category: '', priority: 'MEDIUM', objective: '', description: '', start_date: '', deadline: '',
  department_id: '', co_lead_id: '', members: [], milestones: [], tasks: [], budget: [], resources: [], risks: [],
};

/** Rows the user is adding, one line each, with a remove button. Blank rows are dropped on create. */
function Rows<T extends object>({ rows, onChange, blank, render, addLabel }: {
  rows: T[]; onChange: (rows: T[]) => void; blank: T; addLabel: string;
  render: (row: T, set: (patch: Partial<T>) => void) => ReactNode;
}) {
  return (
    <div className="space-y-2">
      {rows.map((row, i) => (
        <div key={i} className="flex items-end gap-2 rounded-lg bg-slate-50 p-3">
          <div className="grid flex-1 gap-2 sm:grid-cols-4">{render(row, (patch) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r))))}</div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove row" onClick={() => onChange(rows.filter((_, j) => j !== i))}><X size={15} /></Button>
        </div>
      ))}
      <Button type="button" variant="outline" className="gap-1" onClick={() => onChange([...rows, { ...blank }])}><Plus size={14} /> {addLabel}</Button>
    </div>
  );
}

/**
 * Guided project creation. Everything is held in the browser until the last
 * step, then sent through the project APIs that already exist (project, team,
 * milestones, checklist) and the planning APIs (budget, resources, risks), in
 * that order. If a later call fails the project still exists, so the result
 * names what did not go through and links to the project to finish there.
 */
export function ProjectWizard() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [d, setD] = useState<Draft>(EMPTY);
  const [memberPick, setMemberPick] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ id: string; problems: string[] } | null>(null);
  const { data: departments = [] } = useQuery({ queryKey: ['departments'], queryFn: () => usersApi.getDepartments() });
  const text = (k: keyof Draft) => ({ value: d[k] as string, onChange: (e: { target: { value: string } }) => setD({ ...d, [k]: e.target.value }) });

  const clean = {
    milestones: d.milestones.filter((m) => m.name.trim()),
    tasks: d.tasks.filter((t) => t.title.trim()),
    budget: d.budget.filter((b) => b.category.trim() && b.description.trim() && Number(b.plannedAmount) > 0),
    resources: d.resources.filter((r) => r.name.trim() && Number(r.plannedQty) > 0),
    risks: d.risks.filter((r) => r.title.trim()),
  };
  const plannedTotal = clean.budget.reduce((sum, b) => sum + Math.round(Number(b.plannedAmount) * 100), 0) / 100;

  const basics = createProjectSchema.safeParse({
    title: d.title, priority: d.priority, objective: d.objective, description: d.description, deadline: d.deadline,
    ...(d.project_type && { project_type: d.project_type }), ...(d.category && { category: d.category }), ...(d.start_date && { start_date: d.start_date }),
  });
  const next = () => {
    if (step === 0 && !basics.success) { setErrors(basics.error.issues.map((i) => i.message)); return; }
    if (step === 0 && d.start_date && d.deadline < d.start_date) { setErrors(['The deadline is before the start date']); return; }
    setErrors([]); setStep(step + 1);
  };

  const create = async () => {
    setBusy(true);
    const problems: string[] = [];
    let id = '';
    try {
      const project = await projectsApi.createProject({
        title: d.title.trim(), priority: d.priority, objective: d.objective.trim(), description: d.description.trim(), deadline: d.deadline,
        ...(d.project_type && { project_type: d.project_type }), ...(d.category && { category: d.category }),
        ...(d.start_date && { start_date: d.start_date }), ...(d.co_lead_id && { co_lead_id: d.co_lead_id }),
      });
      id = project.id;
    } catch (e) {
      setErrors([apiMessage(e, 'The project could not be created')]); setBusy(false); return;
    }
    const attempt = async (what: string, run: () => Promise<unknown>) => { try { await run(); } catch (e) { problems.push(`${what}: ${apiMessage(e)}`); } };
    if (d.department_id) await attempt('Department', () => projectsApi.updateProject(id, { department_id: d.department_id }));
    for (const m of d.members) await attempt(`Member ${m.name}`, () => projectsApi.addMember(id, { user_id: m.id, role: 'MEMBER' }));
    for (const m of clean.milestones) await attempt(`Milestone ${m.name}`, () => projectsApi.createMilestone(id, { name: m.name.trim(), ...(m.due_date && { due_date: m.due_date }), ...(m.description && { description: m.description }) }));
    for (const t of clean.tasks) await attempt(`Task ${t.title}`, () => projectsApi.createChecklistItem(id, { title: t.title.trim(), ...(t.due_date && { due_date: t.due_date }) }));
    for (const b of clean.budget) await attempt(`Budget ${b.category}`, () => projectPlanningApi.addLine(id, b));
    for (const r of clean.resources) await attempt(`Resource ${r.name}`, () => projectPlanningApi.addResource(id, { kind: r.kind, name: r.name.trim(), plannedQty: r.plannedQty }));
    for (const r of clean.risks) await attempt(`Risk ${r.title}`, () => projectPlanningApi.addRisk(id, { kind: r.kind, title: r.title.trim(), severity: r.severity, ...(r.mitigation && { mitigation: r.mitigation }) }));
    setBusy(false);
    if (problems.length) setFailed({ id, problems }); else router.push(`/projects/${id}`);
  };

  if (failed) {
    return (
      <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
        <p className="font-semibold">The project was created, but some parts did not go through:</p>
        <ul className="list-disc pl-5">{failed.problems.map((p) => <li key={p}>{p}</li>)}</ul>
        <Link href={`/projects/${failed.id}`} className="inline-block rounded-lg bg-green-700 px-4 py-2 font-medium text-white">Open the project to finish</Link>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <ol className="flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button type="button" disabled={i > step} onClick={() => setStep(i)}
              className={`flex items-center gap-2 rounded-full px-3 py-1 text-sm ${i === step ? 'bg-green-700 text-white' : i < step ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-500'}`}>
              {i < step ? <Check size={14} /> : <span className="text-xs">{i + 1}</span>}{s}
            </button>
          </li>
        ))}
      </ol>

      <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        {step === 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2"><Field label="Project name *"><Input maxLength={255} {...text('title')} /></Field></div>
            <Field label="Type"><Input maxLength={100} placeholder="e.g. Product launch" {...text('project_type')} /></Field>
            <Field label="Priority"><select className={fieldClass} value={d.priority} onChange={(e) => setD({ ...d, priority: e.target.value as Draft['priority'] })}>{['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((p) => <option key={p} value={p}>{label(p)}</option>)}</select></Field>
            <div className="sm:col-span-2"><Field label="Objective *"><Input maxLength={500} placeholder="One line on what success looks like" {...text('objective')} /></Field></div>
            <div className="sm:col-span-2"><Field label="Description and scope *"><textarea rows={4} maxLength={4000} className={fieldClass} {...text('description')} /></Field></div>
            <Field label="Start date"><Input type="date" {...text('start_date')} /></Field>
            <Field label="Deadline *"><Input type="date" min={d.start_date || undefined} {...text('deadline')} /></Field>
            <Field label="Category"><Input maxLength={100} {...text('category')} /></Field>
          </div>
        )}

        {step === 1 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Department"><select className={fieldClass} value={d.department_id} onChange={(e) => setD({ ...d, department_id: e.target.value })}><option value="">Not set</option>{departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
            <Field label="Co-lead"><EmployeePicker value={d.co_lead_id} onChange={(id) => setD({ ...d, co_lead_id: id })} pinned={{ id: '', label: 'No Co-Lead' }} /></Field>
            <div className="sm:col-span-2">
              <Field label="Team members">
                <EmployeePicker value={memberPick} excludeIds={[d.co_lead_id, ...d.members.map((m) => m.id)]} placeholder="Add a person..."
                  onChange={(id, u) => { if (id) { setD({ ...d, members: [...d.members, { id, name: u?.fullName ?? 'Member' }] }); setMemberPick(''); } }} />
              </Field>
              <div className="mt-2 flex flex-wrap gap-2">{d.members.map((m) => (
                <span key={m.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-sm">{m.name}<button type="button" aria-label={`Remove ${m.name}`} onClick={() => setD({ ...d, members: d.members.filter((x) => x.id !== m.id) })}><X size={12} /></button></span>
              ))}</div>
              <p className="mt-2 text-xs text-slate-500">You become the project lead.</p>
            </div>
          </div>
        )}

        {step === 2 && (
          <Rows rows={d.milestones} blank={{ name: '', due_date: '', description: '' }} addLabel="Add milestone or deliverable" onChange={(milestones) => setD({ ...d, milestones })}
            render={(r, set) => (<>
              <div className="sm:col-span-2"><Field label="Milestone or deliverable"><Input value={r.name} maxLength={255} onChange={(e) => set({ name: e.target.value })} /></Field></div>
              <Field label="Due"><Input type="date" value={r.due_date} min={d.start_date || undefined} max={d.deadline || undefined} onChange={(e) => set({ due_date: e.target.value })} /></Field>
              <Field label="Notes"><Input value={r.description} maxLength={2000} onChange={(e) => set({ description: e.target.value })} /></Field>
            </>)} />
        )}

        {step === 3 && (
          <Rows rows={d.tasks} blank={{ title: '', due_date: '' }} addLabel="Add task" onChange={(tasks) => setD({ ...d, tasks })}
            render={(r, set) => (<>
              <div className="sm:col-span-3"><Field label="Task"><Input value={r.title} maxLength={255} onChange={(e) => set({ title: e.target.value })} /></Field></div>
              <Field label="Due"><Input type="date" value={r.due_date} onChange={(e) => set({ due_date: e.target.value })} /></Field>
            </>)} />
        )}

        {step === 4 && (
          <div className="space-y-5">
            <div>
              <h3 className="mb-2 text-sm font-semibold">Budget estimate</h3>
              <Rows rows={d.budget} blank={{ category: '', description: '', plannedAmount: '' }} addLabel="Add budget line" onChange={(budget) => setD({ ...d, budget })}
                render={(r, set) => (<>
                  <Field label="Category"><Input value={r.category} maxLength={60} onChange={(e) => set({ category: e.target.value })} /></Field>
                  <div className="sm:col-span-2"><Field label="Description"><Input value={r.description} maxLength={255} onChange={(e) => set({ description: e.target.value })} /></Field></div>
                  <Field label="Planned amount"><Input type="number" min="0.01" step="0.01" value={r.plannedAmount} onChange={(e) => set({ plannedAmount: e.target.value })} /></Field>
                </>)} />
              <p className="mt-2 text-xs text-slate-500">Planned total {money(plannedTotal.toFixed(2))}. The MD office allocates money after the project exists.</p>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-semibold">Resource requirements</h3>
              <Rows rows={d.resources} blank={{ kind: 'EQUIPMENT', name: '', plannedQty: '1' }} addLabel="Add resource" onChange={(resources) => setD({ ...d, resources })}
                render={(r, set) => (<>
                  <Field label="Kind"><select className={fieldClass} value={r.kind} onChange={(e) => set({ kind: e.target.value })}>{['EQUIPMENT', 'MATERIAL', 'SERVICE', 'OTHER'].map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
                  <div className="sm:col-span-2"><Field label="Name"><Input value={r.name} maxLength={255} onChange={(e) => set({ name: e.target.value })} /></Field></div>
                  <Field label="Quantity"><Input type="number" min="0.01" step="0.01" value={r.plannedQty} onChange={(e) => set({ plannedQty: e.target.value })} /></Field>
                </>)} />
              <p className="mt-2 text-xs text-slate-500">People are added as team members in the previous step.</p>
            </div>
          </div>
        )}

        {step === 5 && (
          <Rows rows={d.risks} blank={{ kind: 'RISK', title: '', severity: 'MEDIUM', mitigation: '' }} addLabel="Add risk, blocker or dependency" onChange={(risks) => setD({ ...d, risks })}
            render={(r, set) => (<>
              <Field label="Type"><select className={fieldClass} value={r.kind} onChange={(e) => set({ kind: e.target.value })}>{['RISK', 'BLOCKER', 'DEPENDENCY'].map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
              <Field label="Title"><Input value={r.title} maxLength={255} onChange={(e) => set({ title: e.target.value })} /></Field>
              <Field label="Severity"><select className={fieldClass} value={r.severity} onChange={(e) => set({ severity: e.target.value })}>{['LOW', 'MEDIUM', 'HIGH'].map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
              <Field label="Mitigation"><Input value={r.mitigation} maxLength={4000} onChange={(e) => set({ mitigation: e.target.value })} /></Field>
            </>)} />
        )}

        {step === 6 && (
          <div className="space-y-3 text-sm">
            <h3 className="text-base font-bold">{d.title}</h3>
            <p className="text-slate-600">{d.objective}</p>
            <ul className="grid gap-1 sm:grid-cols-2">
              <li>Deadline: {d.deadline || '-'}{d.start_date ? ` (starts ${d.start_date})` : ''}</li>
              <li>Priority: {label(d.priority)}</li>
              <li>Department: {departments.find((x) => x.id === d.department_id)?.name ?? 'Not set'}</li>
              <li>Team: {d.members.length} member{d.members.length === 1 ? '' : 's'}{d.co_lead_id ? ' and a co-lead' : ''}</li>
              <li>{clean.milestones.length} milestone{clean.milestones.length === 1 ? '' : 's'}, {clean.tasks.length} task{clean.tasks.length === 1 ? '' : 's'}</li>
              <li>Planned budget {money(plannedTotal.toFixed(2))} across {clean.budget.length} line{clean.budget.length === 1 ? '' : 's'}</li>
              <li>{clean.resources.length} resource{clean.resources.length === 1 ? '' : 's'}, {clean.risks.length} risk{clean.risks.length === 1 ? '' : 's'}</li>
            </ul>
            <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">Documents are attached from the project page once it exists. Review and closure happen there too, with the closure report.</p>
          </div>
        )}
      </div>

      {errors.length ? <ul className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{errors.map((m) => <li key={m}>{m}</li>)}</ul> : null}

      <div className="flex justify-between">
        <Button type="button" variant="outline" disabled={step === 0 || busy} onClick={() => { setErrors([]); setStep(step - 1); }}>Back</Button>
        {step < STEPS.length - 1
          ? <Button type="button" className="bg-green-700 hover:bg-green-800" onClick={next}>Next</Button>
          : <Button type="button" className="bg-green-700 hover:bg-green-800" disabled={busy} onClick={create}>{busy ? 'Creating...' : 'Create project'}</Button>}
      </div>
    </div>
  );
}
