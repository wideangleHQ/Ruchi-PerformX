import { describe, expect, it } from 'vitest';
import { notificationHref } from './notification-links';

const href = (entityType?: string, entityId?: string, taskId?: string) =>
  notificationHref({ entityType, entityId, taskId });

describe('notificationHref', () => {
  it('opens the exact record for modules with a detail page', () => {
    expect(href('task', 't1')).toBe('/tasks/t1');
    expect(href('leave', 'l1')).toBe('/leave/l1');
    expect(href('project', 'p1')).toBe('/projects/p1');
    expect(href('vendor', 'v1')).toBe('/vendors/v1');
    expect(href('kpi', 'k1')).toBe('/kpis?kpi=k1');
  });

  it('falls back to the module list where there is no detail page', () => {
    expect(href('asset', 'a1')).toBe('/assets');
    expect(href('poll', 'x')).toBe('/polls');
    expect(href('rnd', 'r1')).toBe('/rnd');
    expect(href('transfer', 'x')).toBe('/transfers');
  });

  it('uses the legacy task id when no entity was recorded', () => {
    expect(href(undefined, undefined, 't9')).toBe('/tasks/t9');
  });

  it('has no link for visitor arrivals or an empty notification', () => {
    expect(href('visit', 'v1')).toBeNull();
    expect(href()).toBeNull();
  });
});
