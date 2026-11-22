import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { role_enum } from '@prisma/client';

import { TasksService } from './tasks.service';
import { JwtPayload } from '../../common/types/jwt-payload.type';

const who = (role: role_enum, sub = 'u1'): JwtPayload => ({
  sub, role, username: sub, departmentId: null, departmentIds: [], canAccessCareerHR: false,
});

const task = {
  id: 't1', title: 'File GST return', description: 'd', status: 'ASSIGNED', priority: 'MEDIUM', due_date: new Date('2026-12-01'),
  assigned_to_id: 'emp', assigned_by_id: 'boss', task_departments: [{ department_id: 'stores' }], department_id: 'stores', task_attachments: [],
};

function build(scope: { unrestricted: boolean; departmentIds: string[] }) {
  const prisma: Record<string, unknown> = {
    tasks: {
      findFirst: vi.fn(async (_q: unknown) => ({ ...task })),
      update: vi.fn(async (_q: unknown) => ({ ...task })),
    },
    task_status_logs: { create: vi.fn(async (_q: unknown) => ({})) },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
  };
  prisma.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  const service = new TasksService(
    prisma as never,
    { validate: vi.fn() } as never,
    { decorateTaskAttachments: vi.fn(async (a: unknown) => a) } as never,
    { notify: vi.fn(), notifyMany: vi.fn() } as never,
    { resolveDepartmentScope: vi.fn(async () => scope) } as never,
  );
  // Notifications are not what is under test.
  (service as unknown as { sendTransitionNotification: () => Promise<void> }).sendTransitionNotification = async () => undefined;
  return { service, prisma: prisma as { audit_logs: { create: ReturnType<typeof vi.fn> }; task_status_logs: { create: ReturnType<typeof vi.fn> } } };
}

const sales = { unrestricted: false, departmentIds: ['sales'] };
const everyone = { unrestricted: true, departmentIds: [] as string[] };
const logged = (prisma: ReturnType<typeof build>['prisma']) =>
  prisma.audit_logs.create.mock.calls.map(([q]) => (q as { data: Record<string, string> }).data);

describe('task record access', () => {
  it('refuses to open a task from another department by id', async () => {
    const { service } = build(sales);
    await expect(service.findOne('t1', who(role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses to edit a task from another department', async () => {
    const { service, prisma } = build(sales);
    await expect(service.update('t1', { priority: 'HIGH' } as never, who(role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });
});

describe('task audit', () => {
  it('records a status change with who, from, to and the reason, in the same step as the status log', async () => {
    const { service, prisma } = build(everyone);
    await service.transition('t1', 'COMPLETED' as never, who(role_enum.MD, 'md'), 'Done and checked');
    const [entry] = logged(prisma);
    expect(entry).toMatchObject({ user_id: 'md', action: 'TASK_STATUS_CHANGED', entity: 'tasks', entity_id: 't1' });
    expect(JSON.parse(entry!.old_value!)).toEqual({ status: 'ASSIGNED' });
    expect(JSON.parse(entry!.new_value!)).toEqual({ status: 'COMPLETED', reason: 'Done and checked' });
    expect(prisma.task_status_logs.create).toHaveBeenCalledTimes(1);
  });

  it('records only the fields an edit changed, and calls a lone assignee change a reassignment', async () => {
    const { service, prisma } = build(everyone);
    await service.update('t1', { priority: 'HIGH', title: 'File GST return' } as never, who(role_enum.MD));
    const [edit] = logged(prisma);
    expect(edit!.action).toBe('TASK_UPDATED');
    expect(JSON.parse(edit!.new_value!)).toMatchObject({ priority: 'HIGH' });
    expect(JSON.parse(edit!.new_value!)).not.toHaveProperty('title');

    const again = build(everyone);
    (again.service as unknown as { assertAssigneeAccess: () => Promise<void> }).assertAssigneeAccess = async () => undefined;
    await again.service.update('t1', { assignedToId: 'new-person' } as never, who(role_enum.MD));
    expect(logged(again.prisma)[0]!.action).toBe('TASK_REASSIGNED');
  });

  it('writes nothing when an edit changes nothing', async () => {
    const { service, prisma } = build(everyone);
    await service.update('t1', { priority: 'MEDIUM' } as never, who(role_enum.MD));
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });
});
