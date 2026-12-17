import axiosClient from './client';

/**
 * The PS Score half of the performance model. The AT Score lives in
 * `scoring.ts` and `hod-score.ts`, and the two are never merged into one
 * number, here or anywhere else.
 *
 * Field names are snake_case because the KPI tables and DTOs are. Sending a
 * camelCase key is a 400, not a field the server ignores.
 */

export type KpiScope = 'INDIVIDUAL' | 'DEPARTMENT' | 'PROJECT';
export type KpiMode = 'QUANTITATIVE' | 'BINARY' | 'MILESTONE' | 'RATING';
export type KpiDirection = 'HIGHER_IS_BETTER' | 'LOWER_IS_BETTER' | 'EXACT_TARGET';
export type KpiScoringMethod = 'DIRECT' | 'THRESHOLD' | 'RATING' | 'MILESTONE';
export type KpiPeriod = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL';

/** The four statuses of the approved KPI specification. An authority's KPI is
 * published on submit; an employee's waits for a quick approve. */
export type KpiStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'PUBLISHED' | 'DELETED';

/** Phase 2 tables carry plain FK columns, so the server resolves them with
 * `attachUsers` and returns a sibling `<column>_user` property. */
export interface KpiUser {
  id: string;
  full_name: string;
  email: string;
  role: string;
  department_id: string | null;
}

export interface KpiUnit {
  code: string;
  label: string;
  symbol: string;
  group: string;
}

export interface ThresholdBand {
  min_achievement: number;
  score: number;
}

export interface KpiScoringConfig {
  bands?: ThresholdBand[];
  below_band_score?: number;
  rating_scores?: number[];
  max_rating?: number;
  cap_at?: number;
}

export interface Kpi {
  id: string;
  scope: KpiScope;
  owner_user_id: string | null;
  department_id: string | null;
  project_id: string | null;
  name: string;
  description: string | null;
  mode: KpiMode;
  unit_label: string | null;
  unit_symbol: string | null;
  target_value: string | null;
  baseline_value: string | null;
  direction: KpiDirection | null;
  scoring_method: KpiScoringMethod;
  scoring_config: KpiScoringConfig | null;
  weight: string;
  period: KpiPeriod;
  period_start: string;
  period_end: string;
  evidence_required: boolean;
  review_required: boolean;
  status: KpiStatus;
  /** The ten-state status a row held before the four-status change, if any. */
  legacy_status: string | null;
  created_by_id: string;
  approved_by_id: string | null;
  approved_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  locked_at: string | null;
  created_at: string;
  owner_user_id_user?: KpiUser | null;
  created_by_id_user?: KpiUser | null;
}

export interface KpiMilestone {
  id: string;
  kpi_id: string;
  title: string;
  weight: string;
  sequence: number;
  completed_at: string | null;
  completed_by_id: string | null;
}

export interface KpiContribution {
  id: string;
  kpi_id: string;
  user_id: string;
  share: string;
  user_id_user?: KpiUser | null;
}

export interface KpiUpdate {
  id: string;
  kpi_id: string;
  actual_value: string | null;
  binary_done: boolean | null;
  rating: number | null;
  remarks: string | null;
  evidence_url: string | null;
  entered_by_id: string;
  created_at: string;
  entered_by_id_user?: KpiUser | null;
}

export interface KpiRevision {
  id: string;
  kpi_id: string;
  old_target: string | null;
  new_target: string | null;
  old_weight: string | null;
  new_weight: string | null;
  effective_from: string;
  reason: string;
  changed_by_id: string;
  created_at: string;
  changed_by_id_user?: KpiUser | null;
}

/** Achievement and score are separate numbers on purpose: 80% achievement is
 * 80 under DIRECT and can be 100 under a threshold band. */
export interface KpiMeasurement {
  actual_value: number | null;
  rating: number | null;
  achievement: number | null;
  score: number | null;
}

/** One row of the audit log for a KPI: who changed what, old against new. */
export interface KpiHistoryEntry {
  id: string;
  action: string;
  at: string | null;
  by: KpiUser | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** The register's computed columns. Every figure is typed in by a person. */
export interface KpiRegisterMeasured extends KpiMeasurement {
  gap: number | null;
  last_update_at: string | null;
  data_source: 'MANUAL';
}

export interface KpiRegisterRow extends Kpi {
  department_name: string | null;
  measured: KpiRegisterMeasured | null;
}

export interface KpiDetail extends Kpi, KpiMeasurement {
  gap: number | null;
  data_source: 'MANUAL';
  history: KpiHistoryEntry[];
  milestones: KpiMilestone[];
  contributions: KpiContribution[];
  updates: KpiUpdate[];
  revisions: KpiRevision[];
}

export interface PsScoreLine extends KpiMeasurement {
  id: string;
  name: string;
  scope: KpiScope;
  mode: KpiMode;
  status: KpiStatus;
  unit_label: string | null;
  unit_symbol: string | null;
  target_value: number | null;
  weight: number;
  effective_weight: number;
  contribution_share: number;
  contribution: number | null;
  counted: boolean;
}

export interface PsScore {
  user_id: string;
  month: number;
  year: number;
  ps_score: number;
  /** Weight that actually produced the score. Below `declared_weight` when a
   * KPI was cancelled or has no update yet. */
  counted_weight: number;
  /** Weight of every live KPI. Not 100 means the set is incomplete. */
  declared_weight: number;
  kpis: PsScoreLine[];
}

export interface KpiFilters {
  view?: 'own' | 'others';
  q?: string;
  mode?: KpiMode;
  fy?: number;
  from?: string;
  to?: string;
  sort?: 'name' | 'weight' | 'period' | 'updated';
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
  scope?: KpiScope;
  status?: KpiStatus;
  owner_user_id?: string;
  department_id?: string;
  project_id?: string;
  month?: number;
  year?: number;
}

export interface KpiMilestonePayload {
  title: string;
  weight: number;
}

export interface KpiContributionPayload {
  user_id: string;
  share: number;
}

export interface CreateKpiPayload {
  scope: KpiScope;
  owner_user_id?: string;
  department_id?: string;
  project_id?: string;
  name: string;
  description?: string;
  mode: KpiMode;
  unit_label?: string;
  unit_symbol?: string;
  target_value?: number;
  baseline_value?: number;
  direction?: KpiDirection;
  scoring_method: KpiScoringMethod;
  scoring_config?: KpiScoringConfig;
  /** Department and project KPIs only; the server sets an individual KPI's. */
  weight?: number;
  period: KpiPeriod;
  period_start: string;
  period_end: string;
  evidence_required?: boolean;
  review_required?: boolean;
  milestones?: KpiMilestonePayload[];
  contributions?: KpiContributionPayload[];
  save_as_draft?: boolean;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

export interface KpiAllocation {
  user_id: string;
  permitted: number;
  allocated: number;
  remaining: number;
  /** Sum of the set, and whether management has customized it. */
  total: number;
  customized: boolean;
  /** A customized set that no longer totals 100 and waits on a manager. */
  needs_review: boolean;
  kpis: { id: string; name: string; weight: number; status: KpiStatus }[];
}

export interface KpiMessage {
  id: string;
  kpi_id: string;
  user_id: string;
  content: string;
  created_at: string;
  user_id_user?: KpiUser | null;
}

/** One `performance_scores` row as the View Score tab shows it. The numbers are
 * read, never computed, on the client. */
export interface ScoreRow {
  id: string;
  user: { id: string; full_name: string; username: string; email: string; role: string };
  department: { id: string; name: string } | null;
  month: number;
  year: number;
  final_score: number | null;
  self_productivity_score: number | null;
  assigned_task_score: number | null;
  self_actions_completed: number | null;
  self_actions_total: number | null;
  assigned_tasks_completed: number | null;
  assigned_tasks_total: number | null;
  overdue_tasks_count: number | null;
  is_finalized: boolean;
}

export interface ScorePage extends Page<ScoreRow> {
  departments: { id: string; name: string }[];
}

export interface ScoreFilters {
  q?: string;
  department_id?: string;
  user_id?: string;
  month?: number;
  year?: number;
  page?: number;
  limit?: number;
}

export type UpdateKpiPayload = Partial<
  Omit<
    CreateKpiPayload,
    | 'scope'
    | 'mode'
    | 'owner_user_id'
    | 'department_id'
    | 'project_id'
    | 'scoring_method'
    | 'milestones'
    | 'contributions'
    | 'save_as_draft'
  >
>;

export interface CreateKpiMessagePayload {
  content: string;
}

export interface ChangeKpiStatusPayload {
  status: KpiStatus;
  reason?: string;
}

export interface RecordKpiUpdatePayload {
  actual_value?: number;
  binary_done?: boolean;
  rating?: number;
  remarks?: string;
  evidence_url?: string;
}

export interface SetKpiContributionsPayload {
  contributions: KpiContributionPayload[];
}

export interface KpiWeightEntryPayload {
  kpi_id: string;
  weight: number;
}

export interface SetKpiWeightsPayload {
  period_start: string;
  period_end: string;
  weights: KpiWeightEntryPayload[];
}

export interface CreateKpiRevisionPayload {
  new_target?: number;
  new_weight?: number;
  effective_from: string;
  reason: string;
}

export const kpiApi = {
  searchUnits: async (query: string): Promise<KpiUnit[]> => {
    const response = await axiosClient.get<KpiUnit[]>('/kpis/units', {
      params: { q: query },
    });
    return response.data;
  },

  getMyPsScore: async (month?: number, year?: number): Promise<PsScore> => {
    const response = await axiosClient.get<PsScore>('/kpis/ps-score', {
      params: { month, year },
    });
    return response.data;
  },

  getPsScoreFor: async (userId: string, month?: number, year?: number): Promise<PsScore> => {
    const response = await axiosClient.get<PsScore>(`/kpis/ps-score/${userId}`, {
      params: { month, year },
    });
    return response.data;
  },

  getKpis: async (filters: KpiFilters): Promise<Page<KpiRegisterRow>> => {
    const response = await axiosClient.get<Page<KpiRegisterRow>>('/kpis', {
      params: {
        view: filters.view,
        q: filters.q,
        mode: filters.mode,
        fy: filters.fy,
        from: filters.from,
        to: filters.to,
        sort: filters.sort,
        order: filters.order,
        page: filters.page,
        limit: filters.limit,
        scope: filters.scope,
        status: filters.status,
        owner_user_id: filters.owner_user_id,
        department_id: filters.department_id,
        project_id: filters.project_id,
        month: filters.month,
        year: filters.year,
      },
    });
    return response.data;
  },

  getKpi: async (id: string): Promise<KpiDetail> => {
    const response = await axiosClient.get<KpiDetail>(`/kpis/${id}`);
    return response.data;
  },

  /** GET /kpis/allocation/:userId - taken and remaining weight in a period. */
  getAllocation: async (
    userId: string,
    periodStart: string,
    periodEnd: string,
  ): Promise<KpiAllocation> => {
    const response = await axiosClient.get<KpiAllocation>(`/kpis/allocation/${userId}`, {
      params: { period_start: periodStart, period_end: periodEnd },
    });
    return response.data;
  },

  /** PUT /kpis/weights/:userId - HOD, EA or MD replace one employee's distribution. */
  setWeights: async (userId: string, payload: SetKpiWeightsPayload): Promise<KpiAllocation> => {
    const response = await axiosClient.put<KpiAllocation>(`/kpis/weights/${userId}`, payload);
    return response.data;
  },

  /** GET /kpis/scores - existing PS Score rows within the caller's scope. */
  searchScores: async (filters: ScoreFilters): Promise<ScorePage> => {
    const response = await axiosClient.get<ScorePage>('/kpis/scores', {
      params: {
        q: filters.q || undefined,
        department_id: filters.department_id || undefined,
        user_id: filters.user_id || undefined,
        month: filters.month,
        year: filters.year,
        page: filters.page,
        limit: filters.limit,
      },
    });
    return response.data;
  },

  /** POST /kpis/:id/approve - quick approve, PENDING_APPROVAL to PUBLISHED. */
  getAnalytics: async (params: KpiAnalyticsFilters): Promise<KpiAnalytics> =>
    (await axiosClient.get<KpiAnalytics>('/kpis/analytics', { params })).data,

  reassignOwner: async (id: string, ownerUserId: string): Promise<Kpi> =>
    (await axiosClient.patch<Kpi>(`/kpis/${id}/owner`, { owner_user_id: ownerUserId })).data,

  approveKpi: async (id: string): Promise<Kpi> => {
    const response = await axiosClient.post<Kpi>(`/kpis/${id}/approve`);
    return response.data;
  },

  getMessages: async (id: string): Promise<KpiMessage[]> => {
    const response = await axiosClient.get<KpiMessage[]>(`/kpis/${id}/chat`);
    return response.data;
  },

  postMessage: async (id: string, payload: CreateKpiMessagePayload): Promise<KpiMessage> => {
    const response = await axiosClient.post<KpiMessage>(`/kpis/${id}/chat`, payload);
    return response.data;
  },

  createKpi: async (payload: CreateKpiPayload): Promise<Kpi> => {
    const response = await axiosClient.post<Kpi>('/kpis', payload);
    return response.data;
  },

  updateKpi: async (id: string, payload: UpdateKpiPayload): Promise<Kpi> => {
    const response = await axiosClient.patch<Kpi>(`/kpis/${id}`, payload);
    return response.data;
  },

  changeStatus: async (id: string, payload: ChangeKpiStatusPayload): Promise<Kpi> => {
    const response = await axiosClient.patch<Kpi>(`/kpis/${id}/status`, payload);
    return response.data;
  },

  recordUpdate: async (id: string, payload: RecordKpiUpdatePayload): Promise<KpiUpdate> => {
    const response = await axiosClient.post<KpiUpdate>(`/kpis/${id}/updates`, payload);
    return response.data;
  },

  tickMilestone: async (id: string, milestoneId: string): Promise<KpiMilestone> => {
    const response = await axiosClient.post<KpiMilestone>(
      `/kpis/${id}/milestones/${milestoneId}/tick`,
    );
    return response.data;
  },

  setContributions: async (
    id: string,
    payload: SetKpiContributionsPayload,
  ): Promise<KpiContribution[]> => {
    const response = await axiosClient.put<KpiContribution[]>(
      `/kpis/${id}/contributions`,
      payload,
    );
    return response.data;
  },

  createRevision: async (
    id: string,
    payload: CreateKpiRevisionPayload,
  ): Promise<KpiRevision> => {
    const response = await axiosClient.post<KpiRevision>(`/kpis/${id}/revisions`, payload);
    return response.data;
  },
};

export interface KpiAnalyticsFilters {
  fy?: number;
  from?: string;
  to?: string;
  month?: number;
  department_id?: string;
  owner_user_id?: string;
  mode?: KpiMode;
}

export interface KpiSummary {
  count: number;
  measured: number;
  meeting: number;
  below: number;
  /** Mean over measured KPIs only; null when none has a value yet. */
  averageAchievement: number | null;
}

export interface KpiAnalyticsRow {
  id: string;
  name: string;
  department: string | null;
  owner: { id: string; name: string | null } | null;
  target: number | null;
  actual: number | null;
  gap: number | null;
  unitSymbol: string | null;
  achievement: number | null;
  periodEnd: string;
}

export interface KpiAnalytics {
  filters: { fy: number; financialYears: number[]; month: number | null };
  overview: KpiSummary & { active: number; notMeasured: number };
  byDepartment: (KpiSummary & { id: string | null; name: string })[];
  byOwner: (KpiSummary & { id: string; name: string })[];
  top: KpiAnalyticsRow[];
  attention: KpiAnalyticsRow[];
  trend: { label: string; measured: number; averageAchievement: number | null }[];
  remarks: { id: string; kpiId: string; kpi: string | null; remarks: string; at: string; by: string | null }[];
}
