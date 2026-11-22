'use client';

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTasks } from '@/hooks/useQueries';
import { useAuth } from '@/context/AuthContext';
import { useRequests } from '@/hooks/useQueries';
import { TaskList } from '@/components/tasks/TaskList';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { tasksApi } from '@/api/tasks';
import { Plus, Filter, X } from 'lucide-react';
import { FilterBar } from '@/components/filters/FilterBar';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { dayAfter } from '@/lib/filters';

export default function TasksPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const userRole = user?.role;
  const canCreateOfficial = Boolean(userRole) && userRole !== 'EMPLOYEE';
  const canCreateShared = Boolean(userRole) && userRole === 'EMPLOYEE';
  
  const urlType = useSearchParams()?.get('type');
  const [activeTab, setActiveTab] = useState<'OFFICIAL' | 'EMPLOYEE_SHARED' | 'ALL'>(
    urlType === 'ALL' || urlType === 'EMPLOYEE_SHARED' ? urlType : 'OFFICIAL',
  );
  const canCreate = activeTab === 'OFFICIAL' ? canCreateOfficial : activeTab === 'EMPLOYEE_SHARED' ? canCreateShared : false;
  const canDeleteTask = ['HOD', 'EA', 'PA', 'PURCHASE_HEAD', 'DEPARTMENT_CONTROLLER'].includes(user?.role || '');

  const urlFilters = useUrlFilters(['department', 'departments', 'employee', 'state', 'status', 'priority', 'from', 'to']);
  const { values } = urlFilters;
  const departmentList = values.departments;
  const [showFilters, setShowFilters] = useState(urlFilters.count > 0);
  const [search, setSearch]   = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const [deleteTask, setDeleteTask] = useState<any | null>(null);
  const [deleteReason, setDeleteReason] = useState('');

  const filters = {
    title: searchTerm || undefined,
    status: values.status || undefined,
    priority: values.priority || undefined,
    state: values.state || undefined,
    ownerDepartmentId: values.department || undefined,
    ownerDepartmentIds: !values.department ? departmentList : undefined,
    assignedToId: values.employee || undefined,
    createdFrom: values.from || undefined,
    createdTo: values.to ? dayAfter(values.to) : undefined,
    taskType: activeTab === 'ALL' ? undefined : activeTab,
  } as any;

  const { data: tasksData, isLoading } = useTasks(filters);
  const { data: reassignmentRequestsData } = useRequests(
    user?.role === 'EMPLOYEE' ? { type: 'TASK_REASSIGNMENT', limit: 100 } : undefined,
  );
  const tasks = Array.isArray(tasksData) ? tasksData : (tasksData?.data ?? []);
  const reassignedTaskIds = useMemo(
    () => (reassignmentRequestsData?.data ?? [])
      .filter((request) => request.status === 'ACCEPTED' && request.taskId)
      .map((request) => request.taskId as string),
    [reassignmentRequestsData],
  );

  const clearFilters = () => {
    setSearch('');
    urlFilters.clear();
  };

  const hasFilters = search || urlFilters.count > 0;

  const deleteMutation = useMutation({
    mutationFn: () => tasksApi.deleteTask(deleteTask.id, deleteReason.trim()),
    onSuccess: async () => {
      setDeleteTask(null);
      setDeleteReason('');
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Tasks</h1>
          <p className="mt-1 text-gray-500">Manage and track all your tasks in one place</p>
        </div>
        {canCreate && (
          <Link href={`/tasks/new?taskType=${activeTab}`}>
            <Button className="gap-2 bg-green-600 hover:bg-green-700">
              <Plus size={18} />
              New Task
            </Button>
          </Link>
        )}
      </div>

      {/* Tabs */}
      <div className="mb-6 flex space-x-1 rounded-xl bg-gray-100 p-1 w-fit">
        <button
          onClick={() => setActiveTab('OFFICIAL')}
          className={`flex-1 rounded-lg px-6 py-2 text-sm font-medium transition-all ${
            activeTab === 'OFFICIAL' ? 'bg-white text-gray-900 shadow' : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          Official Tasks
        </button>
        <button
          onClick={() => setActiveTab('EMPLOYEE_SHARED')}
          className={`flex-1 rounded-lg px-6 py-2 text-sm font-medium transition-all ${
            activeTab === 'EMPLOYEE_SHARED' ? 'bg-white text-gray-900 shadow' : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          Employee Task Sharing
        </button>
        <button
          onClick={() => setActiveTab('ALL')}
          className={`flex-1 rounded-lg px-6 py-2 text-sm font-medium transition-all ${
            activeTab === 'ALL' ? 'bg-white text-gray-900 shadow' : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          All tasks
        </button>
      </div>

      {/* Search + Filter bar */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Input
            placeholder="Search by title..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pr-8"
          />
          {search && (
            <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
              <X size={14} />
            </button>
          )}
        </div>

        <button
          onClick={() => setShowFilters(!showFilters)}
          className={`flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium transition-colors ${
            hasFilters ? 'border-green-500 bg-green-50 text-green-700' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
          }`}
        >
          <Filter size={16} />
          Filters
          {hasFilters && <span className="ml-1 rounded-full bg-green-600 px-1.5 py-0.5 text-xs text-white">on</span>}
        </button>

        {hasFilters && (
          <button onClick={clearFilters} className="text-sm text-gray-500 hover:text-gray-700 underline">
            Clear all
          </button>
        )}
      </div>

      {/* Filter panel */}
      {showFilters && (
        <div className="mb-4 rounded-lg border border-gray-200 bg-white p-4">
          {departmentList ? (
            <p className="mb-3 text-xs text-gray-500">
              Showing the departments the dashboard counted. Choose a department to look at one.
            </p>
          ) : null}
          <FilterBar filters={urlFilters} fields={['department', 'employee', 'state', 'status', 'priority', 'range']} />
        </div>
      )}

      {/* Task Table */}
      <TaskList
        tasks={tasks}
        isLoading={isLoading}
        reassignedTaskIds={reassignedTaskIds}
        canDeleteTask={canDeleteTask}
        onDeleteTask={setDeleteTask}
      />

      {deleteTask && canDeleteTask ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-xl font-bold text-gray-900">Delete Task</h2>
            <div className="mt-4 space-y-3">
              <div>
                <p className="text-sm font-medium text-gray-600">Task Name</p>
                <p className="mt-1 text-gray-900">{deleteTask.title}</p>
              </div>
              <div>
                <p className="text-sm font-medium text-gray-600">Task Description</p>
                <p className="mt-1 whitespace-pre-wrap text-gray-900">{deleteTask.description}</p>
              </div>
              <div>
                <p className="text-sm font-medium text-gray-600">Delete Reason</p>
                <textarea
                  value={deleteReason}
                  onChange={(event) => setDeleteReason(event.target.value)}
                  required
                  rows={4}
                  className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setDeleteTask(null); setDeleteReason(''); }}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={!deleteReason.trim() || deleteMutation.isPending}
                onClick={() => deleteMutation.mutate()}
              >
                Delete Task
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
