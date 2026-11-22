import axiosClient from './client';

export interface AnalyticsFilters {
  fy?: number;
  month?: number;
  department_id?: string;
  employee_id?: string;
  status?: 'open' | 'completed' | 'overdue';
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  from?: string;
  to?: string;
}

export interface TaskTally {
  assigned: number;
  completed: number;
  pending: number;
  overdue: number;
  rejected: number;
  /** null when there is nothing to rate, which is not 0%. */
  completionRate: number | null;
}

export interface DashboardAnalytics {
  filters: { fy: number; financialYears: number[]; month: number | null; window: { start: string; end: string }; departmentIds: string[]; excludesDepartments: boolean };
  departments: { id: string; name: string }[];
  overview: TaskTally & { employees: number; activeEmployees: number; departments: number };
  departmentTable: (TaskTally & {
    id: string;
    name: string;
    employees: number;
    kpiCount: number;
    kpiAchievement: number | null;
  })[];
  workforce: {
    scorePeriod: { month: number; year: number } | null;
    scored: number;
    topPerformers: { id: string; name: string; department: string | null; points: number }[];
    distribution: { from: number; to: number; count: number }[];
    trend: { label: string; averagePoints: number | null; employees: number }[];
    workload: { id: string; name: string; open: number; overdue: number }[];
    participation: { employees: number; withSelfActions: number; rate: number | null };
  };
  kpi: {
    active: number;
    measured: number;
    meeting: number;
    below: number;
    averageAchievement: number | null;
    trend: { label: string; measured: number; averageAchievement: number | null }[];
    attention: {
      id: string;
      name: string;
      department: string | null;
      owner: { id: string; name: string | null } | null;
      achievement: number | null;
    }[];
  };
  execution: {
    monthly: { label: string; created: number; completed: number; open: number; overdue: number; rejected: number; completedOn: number }[];
    ageing: { label: string; count: number }[];
    priorities: { priority: string; count: number }[];
    oldestOverdue: { id: string; title: string; dueDate: string; assignee: string | null }[];
  };
  management: {
    pendingApprovals: number;
    transferRequests: number;
    escalations: number;
    outstandingReviews: number;
    recentActions: {
      id: string;
      action: string;
      entity: string;
      entityId: string;
      at: string | null;
      by: { id: string; full_name: string };
    }[];
  };
}

export const dashboardAnalyticsApi = {
  get: async (params: AnalyticsFilters): Promise<DashboardAnalytics> =>
    (await axiosClient.get<DashboardAnalytics>('/dashboard/analytics', { params })).data,
};
