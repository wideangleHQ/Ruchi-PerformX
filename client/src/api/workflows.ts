import axiosClient from './client';

/**
 * Phase 3 workflow endpoints: experiments, project planning, event budget plans
 * and asset lifecycle. Amounts are two place strings throughout, never numbers,
 * so no float ever touches money. Field names are the server's (snake_case on
 * the way in from responses, camelCase in request bodies).
 */

export interface PersonRef { id: string; full_name: string; email?: string; role?: string }

export interface WorkspaceDocument {
  id: string;
  kind: string;
  file_name: string;
  file_type: string | null;
  file_size_kb: number | null;
  note: string | null;
  created_at: string;
  url: string | null;
  uploaded_by: PersonRef | null;
}

async function upload<T>(url: string, file: File, kind: string, note?: string): Promise<T> {
  const form = new FormData();
  form.append('file', file);
  form.append('kind', kind);
  if (note) form.append('note', note);
  return (await axiosClient.post<T>(url, form)).data;
}

// ------------------------------------------------------------ experiments

export type ExperimentStage = 'PLANNED' | 'IN_PROGRESS' | 'ANALYSIS' | 'CONCLUDED' | 'ARCHIVED';
export type ReviewState = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'RETURNED' | 'REJECTED';

export interface ExperimentRow {
  id: string;
  project_id: string;
  title: string;
  objective: string;
  hypothesis: string;
  expected_outcome: string;
  stage: ExperimentStage;
  priority: string;
  owner_id: string;
  owner: PersonRef | null;
  project: { id: string; title: string } | null;
  start_date: string | null;
  due_date: string | null;
  review_state: ReviewState;
  updated_at: string;
}

export interface ExperimentDetail extends ExperimentRow {
  findings: string | null;
  observations: string | null;
  conclusion: string | null;
  review_comment: string | null;
  reviewed_by: PersonRef | null;
  members: { id: string; user_id: string; user_id_user: PersonRef | null }[];
  updates: { id: string; kind: string; note: string; created_at: string; author_id_user: PersonRef | null }[];
  documents: WorkspaceDocument[];
  permissions: { edit_plan: boolean; edit_write_up: boolean; review: boolean; submit: boolean };
}

export interface ExperimentFilters {
  q?: string; stage?: string; priority?: string; review_state?: string; project_id?: string; owner_id?: string;
  sort?: string; order?: string; page?: number; limit?: number;
}

export interface ExperimentList { data: ExperimentRow[]; total: number; page: number; limit: number; hasMore: boolean }

export const experimentsApi = {
  list: async (params: ExperimentFilters): Promise<ExperimentList> =>
    (await axiosClient.get<ExperimentList>('/rnd/experiments', { params })).data,
  get: async (id: string) => (await axiosClient.get<ExperimentDetail>(`/rnd/experiments/${id}`)).data,
  create: async (body: {
    projectId: string; title: string; objective: string; hypothesis: string; expectedOutcome: string;
    ownerId: string; priority?: string; memberIds?: string[]; startDate?: string; dueDate?: string;
  }) => (await axiosClient.post<ExperimentDetail>('/rnd/experiments', body)).data,
  update: async (id: string, body: Record<string, string>) => (await axiosClient.patch<ExperimentDetail>(`/rnd/experiments/${id}`, body)).data,
  moveStage: async (id: string, stage: ExperimentStage, note?: string) =>
    (await axiosClient.post<ExperimentDetail>(`/rnd/experiments/${id}/stage`, { stage, note })).data,
  addUpdate: async (id: string, note: string) => (await axiosClient.post<ExperimentDetail>(`/rnd/experiments/${id}/updates`, { note })).data,
  setMembers: async (id: string, memberIds: string[]) => (await axiosClient.put<ExperimentDetail>(`/rnd/experiments/${id}/members`, { memberIds })).data,
  submit: async (id: string) => (await axiosClient.post<ExperimentDetail>(`/rnd/experiments/${id}/submit`)).data,
  review: async (id: string, action: 'APPROVE' | 'RETURN' | 'REJECT', comment?: string) =>
    (await axiosClient.post<ExperimentDetail>(`/rnd/experiments/${id}/review`, { action, comment })).data,
  addDocument: (id: string, file: File, kind: string, note?: string) => upload<WorkspaceDocument>(`/rnd/experiments/${id}/documents`, file, kind, note),
  removeDocument: async (id: string, documentId: string) => { await axiosClient.delete(`/rnd/experiments/${id}/documents/${documentId}`); },
};

// ------------------------------------------------------- project planning

export interface BudgetLine { id: string; category: string; description: string; planned_amount: string; allocated_amount: string; spent_amount: string }
export interface ResourceItem {
  id: string; kind: string; name: string; user_id: string | null; user_id_user?: PersonRef | null; unit: string;
  planned_qty: string; allocated_qty: string; needed_from: string | null; needed_to: string | null; notes: string | null;
}
export interface RiskItem {
  id: string; kind: 'RISK' | 'BLOCKER' | 'DEPENDENCY'; title: string; description: string | null; severity: string; status: string;
  owner_id: string | null; owner_id_user?: PersonRef | null; mitigation: string | null; due_date: string | null; created_at: string;
}

export interface ProjectPlanning {
  project: { id: string; title: string; status: string };
  locked: boolean;
  budget: { lines: BudgetLine[]; totals: { planned: string; allocated: string; spent: string; unallocated: string; remaining: string } };
  resources: { items: ResourceItem[]; short: number };
  risks: { items: RiskItem[]; open: number; blockers_open: number };
  documents: WorkspaceDocument[];
  permissions: { plan: boolean; release_money: boolean };
}

const pp = (id: string, tail = '') => `/projects/${id}/planning${tail}`;

export const projectPlanningApi = {
  get: async (id: string) => (await axiosClient.get<ProjectPlanning>(pp(id))).data,
  addLine: async (id: string, body: { category: string; description: string; plannedAmount: string }) => (await axiosClient.post<ProjectPlanning>(pp(id, '/budget'), body)).data,
  updateLine: async (id: string, lineId: string, body: { category?: string; description?: string; plannedAmount?: string; allocatedAmount?: string; spentAmount?: string }) =>
    (await axiosClient.patch<ProjectPlanning>(pp(id, `/budget/${lineId}`), body)).data,
  removeLine: async (id: string, lineId: string) => (await axiosClient.delete<ProjectPlanning>(pp(id, `/budget/${lineId}`))).data,
  addResource: async (id: string, body: { kind: string; name: string; plannedQty: string; userId?: string; unit?: string; neededFrom?: string; neededTo?: string; notes?: string }) =>
    (await axiosClient.post<ProjectPlanning>(pp(id, '/resources'), body)).data,
  updateResource: async (id: string, resourceId: string, body: { name?: string; plannedQty?: string; allocatedQty?: string; notes?: string }) =>
    (await axiosClient.patch<ProjectPlanning>(pp(id, `/resources/${resourceId}`), body)).data,
  removeResource: async (id: string, resourceId: string) => (await axiosClient.delete<ProjectPlanning>(pp(id, `/resources/${resourceId}`))).data,
  addRisk: async (id: string, body: { kind: string; title: string; description?: string; severity?: string; ownerId?: string; mitigation?: string; dueDate?: string }) =>
    (await axiosClient.post<ProjectPlanning>(pp(id, '/risks'), body)).data,
  updateRisk: async (id: string, riskId: string, body: { status?: string; severity?: string; mitigation?: string; ownerId?: string }) =>
    (await axiosClient.patch<ProjectPlanning>(pp(id, `/risks/${riskId}`), body)).data,
  addDocument: (id: string, file: File, kind: string, note?: string) => upload<WorkspaceDocument>(pp(id, '/documents'), file, kind, note),
  removeDocument: async (id: string, documentId: string) => { await axiosClient.delete(pp(id, `/documents/${documentId}`)); },
};

// ------------------------------------------------------------ event plans

export type PlanState = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'RETURNED' | 'REJECTED';
export interface EventLine { id: string; category: string; description: string; amount: string; vendor_id: string | null; vendor_name: string | null }
export interface EventApproval {
  id: string; action: string; budget_total: string; comment: string | null; revision: number;
  created_at: string; by_id: string; by_id_user?: PersonRef | null;
}
export interface EventPlan {
  event: { id: string; name: string };
  plan: null | {
    state: PlanState; objectives: string | null; department_id: string | null; owner: PersonRef | null; revision: number;
    approved_budget: string | null; estimated_total: string; can_edit_budget: boolean; decision_comment: string | null;
    spending: { estimated: string; actual: string; variance: string; variance_pct: string | null; over_budget: boolean };
  };
  lines?: EventLine[];
  by_category?: { category: string; amount: string }[];
  approvals?: EventApproval[];
  documents?: WorkspaceDocument[];
}

const ep = (id: string, tail = '') => `/events/${id}/plan${tail}`;

export const eventPlanApi = {
  get: async (id: string) => (await axiosClient.get<EventPlan>(ep(id))).data,
  start: async (id: string) => (await axiosClient.post<EventPlan>(ep(id))).data,
  update: async (id: string, body: { objectives?: string; departmentId?: string; ownerId?: string }) => (await axiosClient.patch<EventPlan>(ep(id), body)).data,
  addLine: async (id: string, body: { category: string; description: string; amount: string; vendorName?: string }) => (await axiosClient.post<EventPlan>(ep(id, '/lines'), body)).data,
  updateLine: async (id: string, lineId: string, body: { category?: string; description?: string; amount?: string; vendorName?: string }) =>
    (await axiosClient.patch<EventPlan>(ep(id, `/lines/${lineId}`), body)).data,
  removeLine: async (id: string, lineId: string) => (await axiosClient.delete<EventPlan>(ep(id, `/lines/${lineId}`))).data,
  submit: async (id: string, comment?: string) => (await axiosClient.post<EventPlan>(ep(id, '/submit'), { comment })).data,
  decide: async (id: string, action: 'APPROVE' | 'REJECT' | 'RETURN', comment?: string) => (await axiosClient.post<EventPlan>(ep(id, '/decision'), { action, comment })).data,
  addDocument: (id: string, file: File, kind: string, note?: string) => upload<WorkspaceDocument>(`/events/${id}/documents`, file, kind, note),
  removeDocument: async (id: string, documentId: string) => { await axiosClient.delete(`/events/${id}/documents/${documentId}`); },
};

// ------------------------------------------------------- asset lifecycle

export interface AssetTimelineEntry {
  id: string; at: string; kind: string; note: string | null; cost: string | null; by: PersonRef | null;
  from_user: PersonRef | null; to_user: PersonRef | null; from_department: string | null; to_department: string | null;
}
export interface AssetRequest {
  id: string; kind: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; reason: string; disposal_method: string | null;
  to_department: string | null; requested_by: PersonRef | null; decided_by: PersonRef | null; decision_comment: string | null; created_at: string;
}
export interface AssetLifecycleView {
  asset: { id: string; label: string; asset_type: string; notes: string | null };
  custodian: PersonRef | null;
  department: { id: string | null; name: string | null } | null;
  lifecycle: null | {
    asset_tag: string; category: string; make_model: string | null; serial_number: string | null; specifications: string | null;
    purchase_date: string | null; purchase_cost: string | null; supplier: string | null; warranty_until: string | null;
    next_service_due: string | null; condition: string; availability: string; retired_at: string | null; disposal_method: string | null;
  };
  timeline: AssetTimelineEntry[];
  requests: AssetRequest[];
  documents: WorkspaceDocument[];
  permissions: { register: boolean; edit: boolean; request: boolean; decide: boolean; edit_cost: boolean };
}
export interface LifecycleRow {
  asset_id: string; asset_tag: string; category: string; make_model: string | null; condition: string; availability: string;
  warranty_until: string | null; next_service_due: string | null; label: string | null; department: string | null;
}
export interface LifecycleList { items: LifecycleRow[]; total: number; page: number; pageSize: number }
export interface LifecycleFilters { q?: string; availability?: string; condition?: string; departmentId?: string; sort?: string; dir?: string; page?: number; pageSize?: number }

const al = (id: string, tail = '') => `/assets/${id}/lifecycle${tail}`;

export const assetLifecycleApi = {
  list: async (params: LifecycleFilters) => (await axiosClient.get<LifecycleList>('/assets/lifecycle', { params })).data,
  get: async (id: string) => (await axiosClient.get<AssetLifecycleView>(al(id))).data,
  register: async (id: string, body: Record<string, string>) => (await axiosClient.post<AssetLifecycleView>(al(id), body)).data,
  update: async (id: string, body: Record<string, string>) => (await axiosClient.patch<AssetLifecycleView>(al(id), body)).data,
  startMaintenance: async (id: string, note: string) => (await axiosClient.post<AssetLifecycleView>(al(id, '/maintenance/start'), { note })).data,
  finishMaintenance: async (id: string, body: { note?: string; cost?: string; nextServiceDue?: string; condition?: string }) =>
    (await axiosClient.post<AssetLifecycleView>(al(id, '/maintenance/finish'), body)).data,
  request: async (id: string, body: { kind: string; reason: string; toDepartmentId?: string; disposalMethod?: string }) =>
    (await axiosClient.post<AssetLifecycleView>(al(id, '/requests'), body)).data,
  decide: async (id: string, requestId: string, decision: 'APPROVE' | 'REJECT', comment?: string) =>
    (await axiosClient.post<AssetLifecycleView>(al(id, `/requests/${requestId}/decision`), { decision, comment })).data,
  addDocument: (id: string, file: File, kind: string, note?: string) => upload<WorkspaceDocument>(al(id, '/documents'), file, kind, note),
  removeDocument: async (id: string, documentId: string) => { await axiosClient.delete(al(id, `/documents/${documentId}`)); },
};
