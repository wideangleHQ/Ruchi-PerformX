import axiosClient from './client';
import type { Role } from './types';
import type { AtScoreDetail } from './scoring';
import type { PsScore } from './kpi';
import type { ScoreTrendPoint } from './scoring';

export interface EmployeeSummary {
  total: number;
  active: number;
  inactive: number;
  departments: number;
  withPerformance: number;
}

export interface EmployeeRow {
  id: string;
  fullName: string;
  username: string;
  personnelNumber: string | null;
  role: Role;
  isActive: boolean;
  joinedOn: string | null;
  department: { id: string; name: string } | null;
  /** Decided by the server for this caller. */
  canResetPassword: boolean;
}

export interface AdminResetPasswordPayload {
  newPassword: string;
  confirmPassword: string;
}

export interface EmployeePage {
  data: EmployeeRow[];
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
}

export interface EmployeeFilters {
  q?: string;
  department_id?: string;
  role?: Role;
  active?: 'true' | 'false';
  sort?: 'name' | 'department' | 'role' | 'joined';
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export interface EmployeeOverview {
  id: string;
  fullName: string;
  username: string;
  email: string;
  mobileNumber: string | null;
  personnelNumber: string | null;
  role: Role;
  isActive: boolean;
  joinedOn: string | null;
  createdAt: string | null;
  department: { id: string; name: string } | null;
  reportingTo: { id: string; fullName: string } | null;
}

export interface TaskActivity {
  id: string;
  title: string;
  status: string;
  priority: string | null;
  due_date: string;
  updated_at: string | null;
}

export interface EmployeeProfile {
  overview: EmployeeOverview;
  /** True when the caller may see who this is but not how they perform. */
  performanceRestricted: boolean;
  period?: { month: number; year: number };
  scores?: { at: AtScoreDetail; ps: PsScore } | null;
  tasks?: {
    total: number;
    completed: number;
    pending: number;
    overdue: number;
    rejected: number;
    completionRate: number | null;
    onTimeRate: number | null;
    avgDaysToComplete: number | null;
    sampleSize: number;
  };
  recentTasks?: TaskActivity[];
  selfActions?: {
    counts: Record<string, number>;
    recent: { id: string; title: string; status: string; priority: string; updated_at: string }[];
  };
  history?: ScoreTrendPoint[];
  kpi?: {
    overview: { active: number; measured: number; meeting: number; below: number; averageAchievement: number | null; notMeasured: number };
    trend: { label: string; measured: number; averageAchievement: number | null }[];
    remarks: { id: string; kpiId: string; kpi: string | null; remarks: string; at: string; by: string | null }[];
  } | null;
}

export const employeesApi = {
  /** PATCH /users/:id/admin-reset-password */
  resetPassword: async (id: string, payload: AdminResetPasswordPayload) =>
    (await axiosClient.patch<{ message: string }>(`/users/${id}/admin-reset-password`, payload)).data,

  summary: async (): Promise<EmployeeSummary> =>
    (await axiosClient.get<EmployeeSummary>('/employees/summary')).data,

  list: async (filters: EmployeeFilters): Promise<EmployeePage> =>
    (await axiosClient.get<EmployeePage>('/employees', { params: filters })).data,

  /** `me` is the caller's own profile; anything else is an employee id. */
  profile: async (id: string, params: { month?: number; year?: number; months?: number }) =>
    (await axiosClient.get<EmployeeProfile>(`/employees/${id}`, { params })).data,
};
