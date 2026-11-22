import { describe, expect, it } from 'vitest';
import { dayAfter, fyLabel, kpiHref, taskListHref, windowOf } from './filters';

describe('windowOf', () => {
  it('is the whole financial year, 1 April to 31 March', () => {
    expect(windowOf({ fy: '2026' })).toEqual({ from: '2026-04-01', to: '2027-03-31' });
  });

  it('puts January to March in the year after the one the financial year starts in', () => {
    expect(windowOf({ fy: '2026', month: '2' })).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(windowOf({ fy: '2026', month: '4' })).toEqual({ from: '2026-04-01', to: '2026-04-30' });
  });

  it('knows a leap February', () => {
    expect(windowOf({ fy: '2027', month: '2' })).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });

  it('prefers a custom range over the year and month', () => {
    expect(windowOf({ fy: '2026', month: '5', from: '2026-06-10', to: '2026-06-20' })).toEqual({ from: '2026-06-10', to: '2026-06-20' });
  });
});

describe('links', () => {
  it('names the financial year by the year it starts in', () => {
    expect(fyLabel(2026)).toBe('FY 2026-27');
  });

  it('adds one day for the exclusive upper bound, across a month end and a leap day', () => {
    expect(dayAfter('2026-12-31')).toBe('2027-01-01');
    expect(dayAfter('2028-02-28')).toBe('2028-02-29');
  });

  it('builds a task list link from the filters and leaves out what is not set', () => {
    expect(taskListHref({ state: 'overdue', department: 'd1' })).toBe('/tasks?type=ALL&state=overdue&department=d1');
  });

  it('builds a KPI register link on a tab with the filters carried', () => {
    expect(kpiHref({ tab: 'analytics', employee: 'e1', fy: '2026' })).toBe('/kpis?tab=analytics&fy=2026&employee=e1');
    expect(kpiHref({})).toBe('/kpis');
  });
});
