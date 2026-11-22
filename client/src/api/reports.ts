import axiosClient from './client';

export type ReportType =
  | 'organization'
  | 'employees'
  | 'kpis'
  | 'tasks'
  | 'participation'
  | 'leave'
  | 'leave-balances'
  | 'approvals'
  | 'audit';

export type ReportFormat = 'xlsx' | 'pdf' | 'csv';

export interface ReportColumn {
  key: string;
  label: string;
  kind: 'text' | 'number' | 'percent' | 'date' | 'datetime';
}

export interface ReportPage {
  type: ReportType;
  title: string;
  columns: ReportColumn[];
  rows: Record<string, string | number | null>[];
  total: number;
  page: number;
  limit: number;
  summary: { label: string; value: string | number | null }[];
  period: { from: string; to: string };
  filters: string[];
  generatedAt: string;
}

/** The query the report routes take; the names are the shared filter names the server uses. */
export interface ReportParams {
  fy?: number;
  month?: number;
  from?: string;
  to?: string;
  department_id?: string;
  employee_id?: string;
  status?: string;
  state?: string;
  priority?: string;
  kpi_status?: string;
  q?: string;
  module?: string;
  action?: string;
  page?: number;
  limit?: number;
}

export const reportsApi = {
  catalog: async () =>
    (await axiosClient.get<{ type: ReportType; title: string; description: string }[]>('/reports')).data,

  preview: async (type: ReportType, params: ReportParams) =>
    (await axiosClient.get<ReportPage>(`/reports/${type}`, { params })).data,

  /** The file as a blob, with the name the server chose. */
  download: async (type: ReportType, format: ReportFormat, params: ReportParams) => {
    const response = await axiosClient.get<Blob>(`/reports/${type}/export`, {
      params: { ...params, format, page: undefined, limit: undefined },
      responseType: 'blob',
    });
    const name = /filename="([^"]+)"/.exec(String(response.headers['content-disposition'] ?? ''))?.[1];
    return { blob: response.data, filename: name ?? `report.${format}` };
  },
};
