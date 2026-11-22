import axiosClient from './client';

export interface AuditEntry {
  id: string;
  action: string;
  module: string;
  entity: string;
  entityId: string;
  at: string;
  actor: { id: string; name: string; role: string; department: string | null };
  description: string | null;
  reason: string | null;
  source: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

export interface AuditPage {
  data: AuditEntry[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export interface AuditParams {
  q?: string;
  module?: string;
  entity?: string;
  entity_id?: string;
  action?: string;
  user_id?: string;
  department_id?: string;
  from?: string;
  to?: string;
  sort?: 'at' | 'action';
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export const auditApi = {
  search: async (params: AuditParams) => (await axiosClient.get<AuditPage>('/audit', { params })).data,
  actions: async () => (await axiosClient.get<string[]>('/audit/actions')).data,
};
