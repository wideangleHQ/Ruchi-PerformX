'use client';

import { useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/context/AuthContext';
import { CreateKpiPayload } from '@/api/kpi';
import { useCreateKpi, useMyPsScore } from '@/hooks/useKpi';
import { KpiDetailSheet } from '@/components/kpi/kpi-detail-sheet';
import { KpiFormDialog } from '@/components/kpi/kpi-form-dialog';
import { KpiScoreTab } from '@/components/kpi/kpi-score-tab';
import { KpiRegister } from '@/components/kpi/kpi-register';
import { KpiAnalyticsView } from '@/components/kpi/kpi-analytics';
import {
  AUTHORITY_ROLES,
  formatNumber,
  formatPercent,
  formatValue,
  scoreBand,
} from '@/components/kpi/display';

type Tab = 'own' | 'others' | 'analytics' | 'score';

const TABS: [Tab, string][] = [
  ['own', 'View your KPI'],
  ['others', 'View others KPI'],
  ['analytics', 'Analytics'],
  ['score', 'View score'],
];

function errorMessage(error: unknown) {
  const response = (error as { response?: { data?: { message?: string | string[] } } })
    .response;
  const message = response?.data?.message;
  return Array.isArray(message) ? message[0] : message || 'Something went wrong';
}

/**
 * One page for the module: the caller's PS Score at the top, the KPIs they can
 * see below it.
 *
 * The PS Score is shown on its own and never averaged with the Action Tracker
 * score. An employee can complete every task on time and still miss the target
 * their role exists to hit, and one blended number would hide which of the two
 * is the problem.
 *
 * MD, EA, PA, HOD, and Department Controller get three tabs: their own KPIs,
 * everyone else's they may see, and the PS Score search. Everyone else gets the
 * list of KPIs they can see, with no tabs, because they have nobody else's to
 * look at and no new score access.
 */
export function KpiClient() {
  const { user } = useAuth();
  const isAuthority = !!user && AUTHORITY_ROLES.includes(user.role);

  const router = useRouter();
  const pathname = usePathname();
  const query = useSearchParams();
  const requested = query?.get('tab') as Tab | null;
  const [tab, setTabState] = useState<Tab>(requested && TABS.some(([key]) => key === requested) ? requested : 'own');
  const setTab = (next: Tab) => {
    setTabState(next);
    const params = new URLSearchParams(query?.toString());
    params.set('tab', next);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };
  const { data: psScore } = useMyPsScore();
  const createKpi = useCreateKpi();

  const [formOpen, setFormOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // A notification deep link arrives as /kpis?kpi=<id>.
  const [openKpiId, setOpenKpiId] = useState<string | null>(query?.get('kpi') ?? null);

  const submit = async (payload: CreateKpiPayload) => {
    setFormError(null);
    try {
      await createKpi.mutateAsync(payload);
      setFormOpen(false);
    } catch (caught) {
      setFormError(errorMessage(caught));
    }
  };

  const band = psScore ? scoreBand(psScore.ps_score) : null;
  const weightGap =
    psScore && Math.abs(psScore.declared_weight - 100) > 0.05
      ? psScore.declared_weight
      : null;

  return (
    <div className="space-y-6 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">KPIs and PS Score</h1>
          <p className="text-sm text-slate-500">
            Whether your role is delivering the outcomes it exists to deliver.
            Separate from the Action Tracker score, on purpose.
          </p>
        </div>
        {user ? (
          <Button type="button" onClick={() => setFormOpen(true)}>
            <Plus size={16} /> {isAuthority ? 'Define or assign a KPI' : 'Define your KPI'}
          </Button>
        ) : null}
      </header>

      {psScore ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-slate-500">
                PS Score, {psScore.month}/{psScore.year}
              </p>
              <p className="text-4xl font-bold text-slate-900">
                {formatNumber(psScore.ps_score)}
              </p>
              {band ? (
                <p className={`text-sm font-medium ${band.tone}`}>{band.label}</p>
              ) : null}
            </div>
            <p className="text-xs text-slate-500">
              Scored on {formatNumber(psScore.counted_weight)}% of weight
              {psScore.counted_weight < psScore.declared_weight
                ? ', the rest is not measured yet and is left out rather than counted as zero'
                : ''}
            </p>
          </div>

          {weightGap !== null ? (
            <p className="mt-3 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <AlertTriangle size={15} />
              This KPI set weighs {formatNumber(weightGap)}%, not 100%. The score is
              normalised over what is there, so it still reads out of 100.
            </p>
          ) : null}

          {psScore.kpis.length > 0 ? (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
                    <th className="py-2">KPI</th>
                    <th className="py-2">Target</th>
                    <th className="py-2">Actual</th>
                    <th className="py-2">Achievement</th>
                    <th className="py-2">Score</th>
                    <th className="py-2">Weight</th>
                    <th className="py-2">Contribution</th>
                  </tr>
                </thead>
                <tbody>
                  {psScore.kpis.map((line) => (
                    <tr
                      key={line.id}
                      className="cursor-pointer border-t border-slate-100 hover:bg-slate-50"
                      onClick={() => setOpenKpiId(line.id)}
                    >
                      <td className="py-2">
                        <span className="text-slate-800">{line.name}</span>
                        {!line.counted ? (
                          <span className="ml-2 text-xs text-slate-400">
                            {line.status === 'DELETED' ? 'deleted' : 'not measured'}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 text-slate-600">
                        {formatValue(line.target_value, line.unit_symbol)}
                      </td>
                      <td className="py-2 text-slate-600">
                        {formatValue(line.actual_value, line.unit_symbol)}
                      </td>
                      <td className="py-2 text-slate-600">
                        {formatPercent(line.achievement)}
                      </td>
                      <td className="py-2 text-slate-600">
                        {line.score === null ? '-' : formatNumber(line.score)}
                      </td>
                      <td className="py-2 text-slate-600">
                        {formatNumber(line.weight)}%
                        {line.contribution_share < 100 ? (
                          <span className="ml-1 text-xs text-slate-400">
                            &times; {formatNumber(line.contribution_share)}% share
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 font-medium text-slate-800">
                        {line.contribution === null ? '-' : formatNumber(line.contribution)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-4 text-sm text-slate-500">
              No KPI covers this month yet.
            </p>
          )}
        </section>
      ) : null}

      {isAuthority ? (
        <nav className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
          {TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setTab(key);
              }}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${
                tab === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      ) : null}

      {isAuthority && tab === 'score' ? (
        <KpiScoreTab />
      ) : isAuthority && tab === 'analytics' ? (
        <KpiAnalyticsView onOpen={setOpenKpiId} />
      ) : (
        <KpiRegister
          view={isAuthority && (tab === 'own' || tab === 'others') ? tab : undefined}
          isAuthority={isAuthority}
          userId={user?.id}
          onOpen={setOpenKpiId}
        />
      )}

      {user ? (
        <KpiFormDialog
          open={formOpen}
          onClose={() => setFormOpen(false)}
          onSubmit={submit}
          isPending={createKpi.isPending}
          error={formError}
          selfId={user.id}
          canAssign={isAuthority}
        />
      ) : null}

      {openKpiId ? (
        <KpiDetailSheet id={openKpiId} onClose={() => setOpenKpiId(null)} />
      ) : null}
    </div>
  );
}
