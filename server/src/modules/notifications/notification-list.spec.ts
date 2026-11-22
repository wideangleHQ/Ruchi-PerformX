import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';

import { NotificationsService } from './notifications.service';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'n1',
  user_id: 'u1',
  task_id: null,
  type: 'LEAVE_APPROVED',
  title: 't',
  message: 'm',
  is_read: false,
  entity_type: 'leave',
  entity_id: 'leave-1',
  created_at: new Date('2026-11-01'),
  ...over,
});

function build(found: unknown = row()) {
  const prisma = {
    notifications: {
      findMany: vi.fn(async () => [row()]),
      count: vi.fn(async () => 1),
      findUnique: vi.fn(async () => found),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, service: new NotificationsService(prisma as never, {} as never, {} as never) };
}

describe('notification list', () => {
  it('returns what the notification is about, so the client can open the record', async () => {
    const { service } = build();
    const result = await service.getUserNotifications('u1');
    expect(result.data[0]).toMatchObject({ entityType: 'leave', entityId: 'leave-1' });
  });
});

describe('markAsRead', () => {
  it('refuses another users notification', async () => {
    const { service, prisma } = build(row({ user_id: 'someone-else' }));
    await expect(service.markAsRead('n1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.notifications.update).not.toHaveBeenCalled();
  });

  it('marks the callers own notification read', async () => {
    const { service, prisma } = build();
    await service.markAsRead('n1', 'u1');
    expect(prisma.notifications.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { is_read: true } }),
    );
  });
});
