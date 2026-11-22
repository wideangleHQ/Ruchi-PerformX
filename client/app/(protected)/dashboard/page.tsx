'use client';

import {
  Bell,
  CheckCircle2,
  ClipboardList,
} from 'lucide-react';

import { useDashboard } from '@/hooks/useQueries';
import { useAuth } from '@/context/AuthContext';
import { ManagementAnalytics } from '@/components/dashboard/ManagementAnalytics';
import { NotificationPopup } from '@/components/dashboard/NotificationPopup';
import { BirthdayCards } from '@/components/dashboard/BirthdayCards';
import { HolidayBanner } from '@/components/dashboard/HolidayBanner';
import { PollsSection } from '@/components/dashboard/PollsSection';
import { PersonalScoreCards } from '@/components/dashboard/PersonalScoreCards';

const kpiConfig = [
  { key: 'activeTasks' as const, title: 'Active Tasks', subtitle: 'Across all departments', icon: ClipboardList, suffix: '' },
  { key: 'employeeSharedTasks' as const, title: 'Shared Tasks', subtitle: 'Active employee tasks', icon: ClipboardList, suffix: '' },
  { key: 'pendingRequests' as const, title: 'Pending Requests', subtitle: 'Awaiting review', icon: Bell, suffix: '' },
  { key: 'completionRate' as const, title: 'Completion Rate', subtitle: 'Current month', icon: CheckCircle2, suffix: '%' },
];

export default function DashboardPage() {
  const { data, isLoading, isError } = useDashboard();
  const { user } = useAuth();
  const showManagement = !!user && ['MD', 'EA', 'PA', 'HOD'].includes(user.role);
  const currentDate = new Intl.DateTimeFormat('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  }).format(new Date());
  const kpis = data
    ? kpiConfig.map(({ key, title, subtitle, icon, suffix }) => ({
        title,
        subtitle,
        icon,
        value: `${Number(data[key]).toLocaleString()}${suffix}`,
      }))
    : [];

  if (isLoading) {
    return (
      <div className="flex min-h-[400px] items-center justify-center rounded-2xl border border-slate-200 bg-white">
        <p className="text-sm font-medium text-slate-500">Loading dashboard...</p>
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="flex min-h-[400px] items-center justify-center rounded-2xl border border-red-200 bg-red-50">
        <p className="text-sm font-medium text-red-700">Failed to load dashboard data.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <NotificationPopup />
      {/* ── Page Header ── */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Dashboard
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Welcome back. Workflow and operational delivery overview.
          </p>
        </div>
        <div className="text-xs font-medium text-slate-500">
          {currentDate}
        </div>
      </div>

      <HolidayBanner holiday={data.upcomingHoliday} />

      {/* ── AT & PS Personal Score Cards ── */}
      <PersonalScoreCards />

      {/* ── KPI Cards ── */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map(({ title, value, subtitle, icon: Icon }) => (
          <div
            key={title}
            className="group flex flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition-all hover:border-green-200 hover:shadow-md"
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-green-50 text-green-700 transition-colors group-hover:bg-green-100">
                <Icon size={24} />
              </div>
            </div>
            <div className="mt-auto">
              <p className="text-sm font-medium text-slate-500">{title}</p>
              <p className="mt-1 text-3xl font-bold tracking-tight text-slate-900">{value}</p>
              <p className="mt-1 text-xs text-slate-500">{subtitle}</p>
            </div>
          </div>
        ))}
      </section>

      <BirthdayCards birthdays={data.birthdays ?? []} />

      <PollsSection polls={data.activePolls ?? []} />

      {showManagement ? <ManagementAnalytics /> : null}
    </div>
  );
}
