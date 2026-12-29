'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { employeesApi, type EmployeeFilters, type EmployeeRow } from '@/api/employees';
import { ResetPasswordDialog } from '@/components/employees/reset-password-dialog';
import type { Role } from '@/api/types';
import { useDepartmentOptions } from '@/components/pickers';
import { Avatar, Empty, Metric, ROLE_LABELS, Skeleton } from '@/components/employees/parts';

const DIRECTORY_ROLES: string[] = ['MD', 'EA', 'PA', 'HOD'];
const RESET_ROLES: string[] = ['MD', 'EA', 'PA'];
const ROLES: Role[] = ['MD', 'EA', 'PA', 'HOD', 'DEPARTMENT_CONTROLLER', 'PURCHASE_HEAD', 'EMPLOYEE', 'HR', 'ADMIN'];
const PAGE_SIZE = 20;

type Sort = NonNullable<EmployeeFilters['sort']>;

/**
 * The Employees directory for MD, EA, PA and HOD. Every filter lives in the URL,
 * so opening a profile and pressing back lands on the same search, page and
 * sort. The server applies the caller's department scope; nothing here narrows
 * the list on its own.
 */
export function EmployeesClient() {
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const allowed = !!user && DIRECTORY_ROLES.includes(user.role);

  const filters: EmployeeFilters = {
    q: params.get('q') || undefined,
    department_id: params.get('department') || undefined,
    role: (params.get('role') as Role) || undefined,
    active: (params.get('active') as 'true' | 'false') || undefined,
    sort: (params.get('sort') as Sort) || 'name',
    order: params.get('order') === 'desc' ? 'desc' : 'asc',
    page: Number(params.get('page')) || 1,
    limit: PAGE_SIZE,
  };

  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!('page' in patch)) next.delete('page');
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  const [resetting, setResetting] = useState<EmployeeRow | null>(null);
  const canReset = !!user && RESET_ROLES.includes(user.role);
  const [search, setSearch] = useState(filters.q ?? '');
  useEffect(() => {
    const timer = setTimeout(() => {
      if ((search.trim() || undefined) !== filters.q) set({ q: search.trim() || undefined });
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const departments = useDepartmentOptions();
  const summary = useQuery({ queryKey: ['employees', 'summary'], queryFn: employeesApi.summary, enabled: allowed });
  const list = useQuery({
    queryKey: ['employees', 'list', filters],
    queryFn: () => employeesApi.list(filters),
    enabled: allowed,
    placeholderData: keepPreviousData,
  });

  if (user && !allowed) {
    return <Empty>The employee directory is for the MD, EA, PA and department heads.</Empty>;
  }

  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.limit)) : 1;
  const sortBy = (sort: Sort) =>
    set({
      sort,
      order: filters.sort === sort && filters.order === 'asc' ? 'desc' : 'asc',
    });
  const arrow = (sort: Sort) => (filters.sort === sort ? (filters.order === 'asc' ? ' ↑' : ' ↓') : '');
  const here = params.toString();

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Employees</h1>
        <p className="mt-1 text-sm text-slate-500">
          {user?.role === 'HOD' ? 'People in your department.' : 'People across the company.'}
        </p>
      </header>

      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Metric label="Employees" value={summary.data?.total ?? null} loading={summary.isLoading} />
        <Metric
          label="Active"
          value={summary.data?.active ?? null}
          loading={summary.isLoading}
          hint={summary.data ? `${summary.data.inactive} inactive` : undefined}
        />
        <Metric label="Departments" value={summary.data?.departments ?? null} loading={summary.isLoading} />
        <Metric
          label="With performance records"
          value={summary.data?.withPerformance ?? null}
          loading={summary.isLoading}
        />
      </section>
      {summary.isError ? <p className="text-sm text-red-600">The headline numbers could not be loaded.</p> : null}

      <section className="rounded-2xl border border-slate-200 bg-white">
        <div className="grid gap-3 border-b border-slate-100 p-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative lg:col-span-2">
            <Search size={15} className="absolute left-3 top-2.5 text-slate-400" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Name, employee ID or username"
              aria-label="Search employees"
              className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm outline-none focus:border-green-500"
            />
          </div>
          <select
            aria-label="Department"
            value={filters.department_id ?? ''}
            onChange={(event) => set({ department: event.target.value || undefined })}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
          >
            <option value="">All departments</option>
            {departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Role"
            value={filters.role ?? ''}
            onChange={(event) => set({ role: event.target.value || undefined })}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
          >
            <option value="">All roles</option>
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {ROLE_LABELS[role]}
              </option>
            ))}
          </select>
          <select
            aria-label="Status"
            value={filters.active ?? ''}
            onChange={(event) => set({ active: event.target.value || undefined })}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
          >
            <option value="">Active and inactive</option>
            <option value="true">Active</option>
            <option value="false">Inactive</option>
          </select>
        </div>

        {list.isError ? (
          <p className="p-6 text-sm text-red-600">The directory could not be loaded.</p>
        ) : list.isLoading ? (
          <div className="space-y-3 p-4">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : list.data && list.data.data.length === 0 ? (
          <div className="p-6">
            <Empty>No employees match these filters.</Empty>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
                  <th className="px-4 py-3">
                    <button type="button" onClick={() => sortBy('name')}>
                      Employee{arrow('name')}
                    </button>
                  </th>
                  <th className="px-4 py-3">ID</th>
                  <th className="px-4 py-3">
                    <button type="button" onClick={() => sortBy('department')}>
                      Department{arrow('department')}
                    </button>
                  </th>
                  <th className="px-4 py-3">
                    <button type="button" onClick={() => sortBy('role')}>
                      Role{arrow('role')}
                    </button>
                  </th>
                  <th className="px-4 py-3">Status</th>
                  {canReset ? <th className="px-4 py-3"><span className="sr-only">Actions</span></th> : null}
                </tr>
              </thead>
              <tbody className={list.isPlaceholderData ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
                {list.data?.data.map((row) => (
                  <tr key={row.id} className="border-t border-slate-100 transition-colors hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <Link
                        href={`/employees/${row.id}?from=${encodeURIComponent(here)}`}
                        className="flex items-center gap-3"
                      >
                        <Avatar name={row.fullName} />
                        <span>
                          <span className="block font-medium text-slate-900">{row.fullName}</span>
                          <span className="block text-xs text-slate-500">@{row.username}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{row.personnelNumber ?? '-'}</td>
                    <td className="px-4 py-3 text-slate-600">{row.department?.name ?? '-'}</td>
                    <td className="px-4 py-3 text-slate-600">{ROLE_LABELS[row.role] ?? row.role}</td>
                    <td className="px-4 py-3">
                      <span className={row.isActive ? 'text-green-700' : 'text-slate-400'}>
                        {row.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canReset ? (
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        {row.canResetPassword ? (
                          <button
                            type="button"
                            onClick={() => setResetting(row)}
                            className="text-sm font-medium text-green-700 hover:underline"
                            aria-label={`Change password of ${row.fullName}`}
                          >
                            Change Password
                          </button>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {list.data && pages > 1 ? (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
            <span>{list.data.total} employees</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={filters.page! <= 1}
                onClick={() => set({ page: String(filters.page! - 1) })}
                className="rounded-lg border border-slate-200 px-3 py-1 disabled:opacity-40"
              >
                Previous
              </button>
              <span>
                Page {filters.page} of {pages}
              </span>
              <button
                type="button"
                disabled={filters.page! >= pages}
                onClick={() => set({ page: String(filters.page! + 1) })}
                className="rounded-lg border border-slate-200 px-3 py-1 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {resetting ? <ResetPasswordDialog employee={resetting} onClose={() => setResetting(null)} /> : null}
    </div>
  );
}
