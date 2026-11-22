import type { Notification } from '@/api/types';

/**
 * Where a notification should land. Records with a detail page go to that
 * record; modules that only have a list page go to the list, or to the list
 * with `?kpi=<id>` where the page opens the record in a sheet.
 *
 * Returns null when there is nowhere an ordinary employee can go (visitor
 * arrivals live in the reception app), so the row renders without a link
 * rather than one that bounces. Visibility is still enforced by the API on
 * the destination page; a link grants nothing.
 */
export function notificationHref(n: Pick<Notification, 'taskId' | 'entityType' | 'entityId'>): string | null {
  const id = n.entityId;
  switch (n.entityType) {
    case 'task': return id ? `/tasks/${id}` : '/tasks';
    case 'leave': return id ? `/leave/${id}` : '/leave';
    case 'project': return id ? `/projects/${id}` : '/projects';
    case 'vendor': return id ? `/vendors/${id}` : '/vendors';
    case 'kpi': return id ? `/kpis?kpi=${id}` : '/kpis';
    case 'asset': return '/assets';
    case 'poll': return '/polls';
    case 'rnd': return '/rnd';
    case 'experiment': return id ? `/rnd?experiment=${id}` : '/rnd';
    case 'event': return id ? `/events/${id}` : '/events';
    case 'asset_item': return id ? `/assets/${id}` : '/assets';
    case 'transfer': return '/transfers';
    case 'request': return '/requests';
    case 'self_action': return '/self-actions';
    case 'visit': return null;
  }
  return n.taskId ? `/tasks/${n.taskId}` : null;
}
