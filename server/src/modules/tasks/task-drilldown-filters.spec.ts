import { describe, expect, it, vi } from 'vitest';
import { role_enum } from '@prisma/client';

import { TasksService } from './tasks.service';
import { TaskFilterDto } from './dto/task-filter.dto';
import { JwtPayload } from '../../common/types/jwt-payload.type';

// The dashboards count tasks one way; these pin that the task list can be
// asked for exactly the same set, so a number that opens a list matches it.

function build(scope = { unrestricted: true, departmentIds: [] as string[] }) {
  const prisma = {
    tasks: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
  };
  const service = new TasksService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    { resolveDepartmentScope: vi.fn().mockResolvedValue(scope) } as never,
  );
  return { service, prisma };
}

const who = (role: role_enum, sub = 'u'): JwtPayload => ({
  sub,
  role,
  username: sub,
  departmentId: null,
  departmentIds: [],
  canAccessCareerHR: false,
});

const whereOf = async (filters: Partial<TaskFilterDto>, scope?: Parameters<typeof build>[0], role: role_enum = role_enum.MD) => {
  const { service, prisma } = build(scope);
  await service.findAll(filters as TaskFilterDto, who(role));
  return JSON.stringify((prisma.tasks.findMany.mock.calls[0]![0] as { where: unknown }).where);
};

describe('task list drilldown filters', () => {
  it('splits open work into pending and overdue on the same instant', async () => {
    const overdue = await whereOf({ state: 'overdue' });
    const pending = await whereOf({ state: 'open' });
    expect(overdue).toContain('"due_date":{"lt"');
    expect(pending).toContain('"due_date":{"gte"');
    for (const text of [overdue, pending]) {
      expect(text).toContain('"notIn":["COMPLETED","REVIEWED","CLOSED","HOD_VERIFIED","REJECTED"]');
    }
  });

  it('counts completed with the same statuses the dashboard does', async () => {
    expect(await whereOf({ state: 'completed' })).toContain('"status":{"in":["COMPLETED","REVIEWED","CLOSED","HOD_VERIFIED"]}');
  });

  it('filters by the department the task sits in, by creation range, priority and assignee together', async () => {
    const text = await whereOf({
      ownerDepartmentId: 'd1',
      createdFrom: '2026-04-01',
      createdTo: '2027-04-01',
      priority: 'HIGH',
      assignedToId: 'e1',
    });
    expect(text).toContain('"department_id":"d1"');
    expect(text).toContain('"created_at":{"gte"');
    expect(text).toContain('"lt"');
    expect(text).toContain('"priority":"HIGH"');
    expect(text).toContain('"assigned_to_id":"e1"');
  });

  it('still applies the callers department scope whatever the query asks for', async () => {
    const text = await whereOf({ ownerDepartmentId: 'other' }, { unrestricted: false, departmentIds: ['mine'] }, role_enum.HOD);
    expect(text).toContain('"department_id":"other"');
    expect(text).toContain('mine');
  });

  it('keeps a due-date filter alongside the state split', async () => {
    const text = await whereOf({ state: 'overdue', dueAfter: '2026-01-01' });
    expect(text).toContain('"gt"');
    expect(text).toContain('"lt"');
  });

  it('takes a list of departments, and a single department wins over the list', async () => {
    expect(await whereOf({ ownerDepartmentIds: ['a', 'b'] })).toContain('"department_id":{"in":["a","b"]}');
    expect(await whereOf({ ownerDepartmentId: 'c', ownerDepartmentIds: ['a', 'b'] })).toContain('"department_id":"c"');
  });
});
