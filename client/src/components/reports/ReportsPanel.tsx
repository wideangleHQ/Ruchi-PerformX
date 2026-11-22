'use client';

import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AuditList } from '@/components/audit/AuditList';
import { Empty, Panel, Skeleton } from '@/components/employees/parts';
import { useUrlFilters } from '@/hooks/useUrlFilters';
import { windowOf } from '@/lib/filters';
import { reportsApi, type ReportFormat, type ReportParams, type ReportType } from '@/api/reports';

const FORMATS: { format: ReportFormat; label: string }[] = [
  { format: 'xlsx', label: 'Excel' },
  { format: 'pdf', label: 'PDF' },
  { format: 'csv', label: 'CSV' },
];

const show = (value: string | number | null, kind: string) => {
  if (value === null || value === '') return '';
  if (kind === 'percent') return `${value}%`;
  if (kind === 'date') return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  if (kind === 'datetime') return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return String(value);
};

async function failureMessage(error: unknown): Promise<string> {
  const response = (error as { response?: { status?: number; data?: unknown } }).response;
  let message: string | undefined;
  const data = response?.data;
  if (data instanceof Blob) {
    try {
      message = JSON.parse(await data.text()).message;
    } catch {
      message = undefined;
    }
  } else if (data && typeof data === 'object') {
    message = (data as { message?: string }).message;
  }
  if (response?.status === 403) return message ?? 'That is outside your department scope.';
  if (response?.status === 400) return message ?? 'Those filters do not fit together.';
  return 'The report could not be created. Try again.';
}

/**
 * Reports for the filters already chosen on the dashboard. It reads the same
 * URL filters as the analytics above it, so changing a filter there changes
 * the preview here, and the file holds the rows the preview shows. The server
 * applies scope; a refusal comes back as a sentence, not an empty table.
 */
export function ReportsPanel() {
  const { values } = useUrlFilters();
  const [type, setType] = useState<ReportType>('organization');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<ReportFormat | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const catalog = useQuery({ queryKey: ['reports', 'catalog'], queryFn: reportsApi.catalog, staleTime: 10 * 60_000 });

  const params: ReportParams = {
    ...(values.fy ? { fy: Number(values.fy) } : {}),
    ...(values.month ? { month: Number(values.month) } : {}),
    ...(values.from && values.to ? { from: values.from, to: values.to } : {}),
    ...(values.department ? { department_id: values.department } : {}),
    ...(values.employee ? { employee_id: values.employee } : {}),
    ...(values.state ? { state: values.state } : {}),
    ...(values.status ? { status: values.status } : {}),
    ...(values.priority ? { priority: values.priority } : {}),
    ...(values.kpiStatus ? { kpi_status: values.kpiStatus } : {}),
  };
  const signature = JSON.stringify(params);
  useEffect(() => setPage(1), [signature]);
  const isAudit = type === 'audit';
  const preview = useQuery({
    queryKey: ['reports', type, params, page],
    queryFn: () => reportsApi.preview(type, { ...params, page, limit: 15 }),
    enabled: !isAudit,
    placeholderData: keepPreviousData,
  });
  const pages = preview.data ? Math.max(1, Math.ceil(preview.data.total / preview.data.limit)) : 1;
  const window = windowOf(values);

  const download = async (format: ReportFormat) => {
    setBusy(format);
    setNotice(null);
    try {
      const { blob, filename } = await reportsApi.download(type, format, params);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setNotice({ kind: 'ok', text: `${filename} is ready. The export is recorded in the audit trail.` });
    } catch (error) {
      setNotice({ kind: 'error', text: await failureMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Panel
      title="Reports and exports"
      action={
        <div className="flex items-center gap-2">
          {FORMATS.map(({ format, label }) => (
            <Button key={format} type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => download(format)}>
              <Download size={14} />
              {busy === format ? 'Preparing...' : label}
            </Button>
          ))}
        </div>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <select
          aria-label="Report"
          value={type}
          onChange={(event) => {
            setType(event.target.value as ReportType);
            setPage(1);
            setNotice(null);
          }}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
        >
          {(catalog.data ?? [{ type: 'organization' as const, title: 'Organization and departments', description: '' }]).map((c) => (
            <option key={c.type} value={c.type}>{c.title}</option>
          ))}
        </select>
        <p className="text-xs text-slate-500">
          {window.from} to {window.to}, with the filters above. Each file lists the same rows as this preview.
        </p>
      </div>

      {notice ? (
        <p
          role="status"
          className={`mb-3 rounded-lg px-3 py-2 text-sm ${notice.kind === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}
        >
          {notice.text}
        </p>
      ) : null}

      {isAudit ? (
        <AuditList
          searchable
          fixed={{
            ...(values.department ? { department_id: values.department } : {}),
            ...(values.employee ? { user_id: values.employee } : {}),
            from: window.from,
            to: window.to,
          }}
        />
      ) : preview.isError ? (
        <Empty>{(preview.error as { response?: { status?: number } })?.response?.status === 403 ? 'That filter is outside your department scope.' : 'The report could not be loaded.'}</Empty>
      ) : preview.isLoading || !preview.data ? (
        <Skeleton className="h-40 w-full" />
      ) : preview.data.rows.length === 0 ? (
        <Empty>No records match these filters.</Empty>
      ) : (
        <>
          {preview.data.summary.length > 0 ? (
            <dl className="mb-4 flex flex-wrap gap-x-8 gap-y-2">
              {preview.data.summary.map((item) => (
                <div key={item.label}>
                  <dd className="text-xl font-semibold text-slate-900">{item.value ?? <span className="text-sm font-normal text-slate-400">Not available</span>}</dd>
                  <dt className="text-xs text-slate-500">{item.label}</dt>
                </div>
              ))}
            </dl>
          ) : null}
          <div className={`overflow-x-auto ${preview.isPlaceholderData ? 'opacity-60' : ''}`}>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
                  {preview.data.columns.map((c) => (
                    <th key={c.key} className={`py-2 pr-4 font-medium ${c.kind === 'number' || c.kind === 'percent' ? 'text-right' : ''}`}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.data.rows.map((row, index) => (
                  <tr key={index} className="border-t border-slate-100">
                    {preview.data.columns.map((c) => (
                      <td key={c.key} className={`py-2 pr-4 text-slate-700 ${c.kind === 'number' || c.kind === 'percent' ? 'text-right tabular-nums' : ''}`}>
                        {show(row[c.key] ?? null, c.kind) || <span className="text-slate-300">-</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
            <span>{preview.data.total} rows</span>
            {pages > 1 ? (
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
                <span>Page {page} of {pages}</span>
                <Button type="button" size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
              </div>
            ) : null}
          </div>
        </>
      )}
    </Panel>
  );
}
