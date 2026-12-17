'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useKpiAllocation, useSetKpiWeights } from '@/hooks/useKpi';
import { formatNumber } from '@/components/kpi/display';

function errorMessage(error: unknown) {
  const response = (error as { response?: { data?: { message?: string | string[] } } }).response;
  const message = response?.data?.message;
  return Array.isArray(message) ? message[0] : message || 'Something went wrong';
}

const cents = (value: string) => Math.round(Number(value) * 100);

/**
 * The weights of one employee's active KPIs in a period, read-only for
 * everybody. With `canManage` (HOD, EA, MD; the server still checks the
 * department) it edits in place: the total updates as values change and Save
 * stays off until it is exactly 100 and every row is a valid weight.
 */
export function KpiWeightsPanel({
  ownerId,
  periodStart,
  periodEnd,
  canManage,
}: {
  ownerId: string;
  periodStart: string;
  periodEnd: string;
  canManage: boolean;
}) {
  const { data } = useKpiAllocation(ownerId, periodStart, periodEnd);
  const save = useSetKpiWeights();
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!data || data.kpis.length === 0) return null;

  const editing = draft !== null;
  const total = editing
    ? data.kpis.reduce((sum, row) => sum + (cents(draft[row.id] ?? '') || 0), 0) / 100
    : data.total;
  const valid =
    editing &&
    data.kpis.every((row) => {
      const c = cents(draft[row.id] ?? '');
      return Number.isFinite(c) && c >= 1 && c <= 10000;
    }) &&
    Math.round(total * 100) === 10000;

  const onSave = async () => {
    if (!draft) return;
    setError(null);
    try {
      await save.mutateAsync({
        userId: ownerId,
        data: {
          period_start: periodStart,
          period_end: periodEnd,
          weights: data.kpis.map((row) => ({ kpi_id: row.id, weight: Number(draft[row.id]) })),
        },
      });
      setDraft(null);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-900">KPI weightage</h3>
        {canManage && !editing ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              setDraft(Object.fromEntries(data.kpis.map((row) => [row.id, String(row.weight)])))
            }
          >
            Edit weights
          </Button>
        ) : null}
      </div>

      {data.needs_review ? (
        <p className="mb-2 text-sm text-amber-800">
          This set totals {formatNumber(data.total)}% and waits for a manager to set the weights.
        </p>
      ) : null}

      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
            <th className="py-1 font-medium">KPI</th>
            <th className="py-1 text-right font-medium">Weightage</th>
          </tr>
        </thead>
        <tbody>
          {data.kpis.map((row) => (
            <tr key={row.id} className="border-t border-slate-100">
              <td className="py-2 pr-3 text-slate-700">{row.name}</td>
              <td className="py-2 text-right text-slate-700">
                {editing ? (
                  <span className="inline-flex items-center gap-1">
                    <Input
                      aria-label={`Weightage of ${row.name}`}
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0.01"
                      max="100"
                      className="w-24 text-right"
                      value={draft[row.id] ?? ''}
                      onChange={(event) =>
                        setDraft({ ...draft, [row.id]: event.target.value })
                      }
                    />
                    %
                  </span>
                ) : (
                  `${formatNumber(row.weight)}%`
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 font-medium text-slate-900">
            <td className="py-2">Total</td>
            <td
              className={`py-2 text-right ${
                editing && !valid ? 'text-rose-700' : ''
              }`}
              aria-live="polite"
            >
              {formatNumber(total)}%
            </td>
          </tr>
        </tfoot>
      </table>

      {editing ? (
        <div className="mt-3 space-y-2">
          {!valid ? (
            <p role="alert" className="text-sm text-rose-700">
              The weights have to total exactly 100%, each between 0.01 and 100.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-rose-700">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={!valid || save.isPending} onClick={onSave}>
              {save.isPending ? 'Saving...' : 'Save'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
