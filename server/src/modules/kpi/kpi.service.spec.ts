import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { Prisma, role_enum } from '@prisma/client';

import { KpiService } from './kpi.service';
import { CreateKpiDto } from './dto/create-kpi.dto';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { DepartmentScope } from '../../common/types/department-scope.type';

// The paths here are the ones where a mistake is silent: a KPI landing in the
// wrong status, a HOD reaching another department, a chat or a score search
// leaking past the caller's scope. Prisma is a hand fake, so each test states
// exactly the rows the service sees.

const SALES = 'sales-dept';
const STORES = 'stores-dept';

const user = (sub: string, role: role_enum): JwtPayload => ({
  sub,
  role,
  username: sub,
  departmentId: null,
  departmentIds: [],
  canAccessCareerHR: false,
});

/** The first argument of a fake's first call, typed by the test that reads it. */
const firstArg = <T>(fn: { mock: { calls: unknown[][] } }): T =>
  fn.mock.calls[0]?.[0] as T;

type Created = { data: Record<string, unknown> };
type ScoreQuery = {
  where: Record<string, unknown> & { users: { AND: unknown[] } };
  skip?: number;
  take?: number;
};

const kpiRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'kpi-1',
  scope: 'INDIVIDUAL',
  owner_user_id: 'emp-1',
  department_id: SALES,
  name: 'Monthly sales',
  status: 'PUBLISHED',
  created_by_id: 'emp-1',
  weight: new Prisma.Decimal(20),
  period_start: new Date('2026-10-01'),
  period_end: new Date('2026-10-31'),
  ...overrides,
});

function build({
  scope = { unrestricted: false, departmentIds: [SALES] } as DepartmentScope,
  kpi = kpiRow(),
  usersById = { 'emp-1': SALES, 'emp-2': STORES } as Record<string, string | null>,
  allocated = [] as number[],
} = {}) {
  const prisma = {
    kpis: {
      findUnique: vi.fn(async () => kpi),
      findMany: vi.fn(async () =>
        allocated.map((weight, i) => ({ id: `a${i}`, weight: new Prisma.Decimal(weight) })),
      ),
      count: vi.fn(async (_query: unknown) => 0),
      findFirst: vi.fn(async (_query: unknown) => null as unknown),
      update: vi.fn(async (_query: unknown) => ({}) as unknown),
      updateMany: vi.fn(async (_query: unknown) => ({ count: 1 })),
      aggregate: vi.fn(async () => ({ _min: { period_start: null } })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'new', ...data })),
    },
    users: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id in usersById ? { department_id: usersById[where.id] } : null,
      ),
      findMany: vi.fn(async () => []),
    },
    kpi_contributions: {
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => [] as { kpi_id: string }[]),
    },
    kpi_milestones: { createMany: vi.fn(), findMany: vi.fn(async () => []) },
    kpi_revisions: { create: vi.fn(async (_query: unknown) => ({})) },
    kpi_messages: {
      findMany: vi.fn(async (_query: unknown) => []),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'm1', ...data })),
    },
    audit_logs: { create: vi.fn(async (_query: unknown) => ({})), findMany: vi.fn(async () => []) },
    kpi_updates: { findMany: vi.fn(async () => []), findFirst: vi.fn(async (_q: unknown) => null as unknown), create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'upd', ...data })) },
    performance_scores: {
      findMany: vi.fn(async (_query: unknown) => []),
      count: vi.fn(async (_query: unknown) => 0),
    },
    departments: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const departmentScope = { resolveDepartmentScope: vi.fn(async () => scope) };
  const notifications = { notifyMany: vi.fn(async (_inputs: unknown) => undefined) };
  const service = new KpiService(
    prisma as never,
    departmentScope as never,
    notifications as never,
  );
  return { service, prisma, notifications };
}

const individual = (overrides: Partial<CreateKpiDto> = {}): CreateKpiDto => ({
  scope: 'INDIVIDUAL',
  name: 'Calls closed',
  mode: 'BINARY',
  scoring_method: 'DIRECT',
  period: 'MONTHLY',
  period_start: '2026-10-01',
  period_end: '2026-10-31',
  ...overrides,
});

describe('KpiService.create', () => {
  it('publishes an authority self KPI with no approval step', async () => {
    const { service, prisma } = build({ usersById: { hod: SALES } });
    await service.create(individual(), user('hod', role_enum.HOD));
    expect(firstArg<Created>(prisma.kpis.create).data).toMatchObject({
      owner_user_id: 'hod',
      status: 'PUBLISHED',
    });
  });

  it('sends an employee self KPI for approval', async () => {
    const { service, prisma } = build();
    await service.create(individual(), user('emp-1', role_enum.EMPLOYEE));
    expect(firstArg<Created>(prisma.kpis.create).data).toMatchObject({
      status: 'PENDING_APPROVAL',
    });
  });

  it('refuses an employee assigning a KPI to somebody else', async () => {
    const { service } = build();
    await expect(
      service.create(individual({ owner_user_id: 'emp-2' }), user('emp-1', role_enum.EMPLOYEE)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a HOD assigning outside their department', async () => {
    const { service } = build();
    await expect(
      service.create(individual({ owner_user_id: 'emp-2' }), user('hod', role_enum.HOD)),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets the MD office assign anywhere', async () => {
    const { service, prisma } = build({ scope: { unrestricted: true, departmentIds: [] } });
    await service.create(individual({ owner_user_id: 'emp-2' }), user('md', role_enum.MD));
    expect(prisma.kpis.create).toHaveBeenCalled();
  });

  it('rejects a weight sent for an individual KPI, from anyone', async () => {
    const { service, prisma } = build();
    await expect(
      service.create(individual({ weight: 90 }), user('emp-1', role_enum.EMPLOYEE)),
    ).rejects.toThrow('set by the system');
    expect(prisma.kpis.create).not.toHaveBeenCalled();
  });

  it('creates an individual KPI at 0 and re-splits the set under the owner lock', async () => {
    const { service, prisma } = build({ allocated: [] });
    prisma.kpis.findMany.mockResolvedValue([{ id: 'new', name: 'Calls closed', weight: new Prisma.Decimal(0), weight_customized: false }] as never);
    const out = await service.create(individual(), user('emp-1', role_enum.EMPLOYEE));
    expect(firstArg<Created>(prisma.kpis.create).data).toMatchObject({ weight: 0 });
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(Number(out.weight)).toBe(100);
  });

  it('does not count a draft against the allocation', async () => {
    const { service, prisma } = build({ allocated: [60, 40] });
    await service.create(
      individual({ save_as_draft: true }),
      user('emp-1', role_enum.EMPLOYEE),
    );
    expect(firstArg<Created>(prisma.kpis.create).data).toMatchObject({ status: 'DRAFT' });
  });
});

describe('KpiService.approve', () => {
  it('lets a HOD quick approve a pending KPI in their department', async () => {
    const { service } = build({ kpi: kpiRow({ status: 'PENDING_APPROVAL' }) });
    const updateMany = vi.fn(async (_query: unknown) => ({ count: 1 }));
    (service as unknown as { prisma: { kpis: { updateMany: unknown } } }).prisma.kpis.updateMany =
      updateMany;
    await service.approve('kpi-1', user('hod', role_enum.HOD));
    expect(updateMany).toHaveBeenCalledOnce();
  });

  it('refuses a HOD approving outside their department', async () => {
    const { service } = build({
      kpi: kpiRow({ status: 'PENDING_APPROVAL', department_id: STORES }),
      scope: { unrestricted: false, departmentIds: [SALES] },
    });
    // The HOD cannot read it either, so the refusal comes from the read check.
    await expect(service.approve('kpi-1', user('hod', role_enum.HOD))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('refuses approving a KPI that is not pending', async () => {
    const { service } = build();
    await expect(service.approve('kpi-1', user('md', role_enum.MD))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('KPI chat access', () => {
  it('refuses someone with no view of the KPI', async () => {
    const { service, prisma } = build({
      kpi: kpiRow({ department_id: STORES, owner_user_id: 'emp-2', created_by_id: 'emp-2' }),
    });
    await expect(
      service.listMessages('kpi-1', user('emp-1', role_enum.EMPLOYEE)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.createMessage('kpi-1', { content: 'hi' }, user('emp-1', role_enum.EMPLOYEE)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.kpi_messages.create).not.toHaveBeenCalled();
  });

  it('reads only the selected KPI thread', async () => {
    const { service, prisma } = build();
    await service.listMessages('kpi-1', user('emp-1', role_enum.EMPLOYEE));
    expect(firstArg<unknown>(prisma.kpi_messages.findMany)).toMatchObject({
      where: { kpi_id: 'kpi-1' },
    });
  });

  it('notifies the owner but not the sender', async () => {
    const { service, notifications } = build({
      kpi: kpiRow({ created_by_id: 'hod' }),
    });
    await service.createMessage('kpi-1', { content: 'hi' }, user('hod', role_enum.HOD));
    const sent = firstArg<{ recipientId: string }[]>(notifications.notifyMany);
    expect(sent.map((n) => n.recipientId)).toEqual(['emp-1']);
  });
});

describe('KpiService.scores', () => {
  it('keeps a HOD search inside their departments whatever the query asks', async () => {
    const { service, prisma } = build();
    await service.scores(
      { department_id: STORES, q: 'asha', page: 1, limit: 20 },
      user('hod', role_enum.HOD),
    );
    const where = firstArg<ScoreQuery>(prisma.performance_scores.count).where;
    expect(where.users.AND).toEqual(
      expect.arrayContaining([
        { department_id: { in: [SALES] } },
        { department_id: STORES },
      ]),
    );
    expect(firstArg<ScoreQuery>(prisma.performance_scores.findMany).where).toEqual(where);
  });

  it('does not invent a period when none is given', async () => {
    const { service, prisma } = build({ scope: { unrestricted: true, departmentIds: [] } });
    await service.scores({ page: 1, limit: 20 }, user('md', role_enum.MD));
    const where = firstArg<ScoreQuery>(prisma.performance_scores.count).where;
    expect(where).not.toHaveProperty('month');
    expect(where).not.toHaveProperty('year');
    expect(where.users.AND).toEqual([]);
  });

  it('searches name, username and email and filters by user, role and period', async () => {
    const { service, prisma } = build({ scope: { unrestricted: true, departmentIds: [] } });
    await service.scores(
      { q: ' Asha ', user_id: 'emp-1', role: role_enum.EMPLOYEE, month: 9, year: 2026 },
      user('md', role_enum.MD),
    );
    const where = firstArg<ScoreQuery>(prisma.performance_scores.count).where;
    expect(where).toMatchObject({ month: 9, year: 2026 });
    expect(where.users.AND).toEqual(
      expect.arrayContaining([
        { id: 'emp-1' },
        { role: role_enum.EMPLOYEE },
        {
          OR: [
            { full_name: { contains: 'Asha', mode: 'insensitive' } },
            { username: { contains: 'Asha', mode: 'insensitive' } },
            { email: { contains: 'Asha', mode: 'insensitive' } },
          ],
        },
      ]),
    );
  });

  it('excludes Digital Marketing from the department list with a filter Prisma accepts', async () => {
    // `not: { contains, mode }` is rejected by Prisma at runtime and made the
    // whole search a 500 for EA and PA; the fake cannot reject it, so the shape is pinned.
    const { service, prisma } = build({ scope: { unrestricted: true, departmentIds: [] } });
    await service.scores({}, user('ea', role_enum.EA));
    const calls = (prisma.departments.findMany as never as { mock: { calls: [{ where: unknown }][] } }).mock.calls;
    expect(calls.at(-1)?.[0].where).toEqual({ NOT: { name: { contains: 'Digital Marketing', mode: 'insensitive' } } });
  });

  it('offers a HOD only their own departments in the filter list', async () => {
    const { service, prisma } = build();
    await service.scores({}, user('hod', role_enum.HOD));
    expect(firstArg<{ where: unknown }>(prisma.departments.findMany as never).where).toEqual({
      id: { in: [SALES] },
    });
  });

  it('paginates on the server', async () => {
    const { service, prisma } = build({ scope: { unrestricted: true, departmentIds: [] } });
    await service.scores({ page: 3, limit: 10 }, user('md', role_enum.MD));
    expect(firstArg<ScoreQuery>(prisma.performance_scores.findMany)).toMatchObject({
      skip: 20,
      take: 10,
    });
  });
});

describe('KpiService.list', () => {
  type ListQuery = { where: { AND: Record<string, unknown>[] }; skip: number; take: number };
  const andOf = (prisma: ReturnType<typeof build>['prisma']) =>
    firstArg<ListQuery>(prisma.kpis.findMany as never).where.AND;

  it('limits the own view to the callers KPIs', async () => {
    const { service, prisma } = build();
    await service.list({ view: 'own' }, user('hod', role_enum.HOD));
    expect(andOf(prisma)).toContainEqual({ owner_user_id: 'hod' });
  });

  it('limits the others view to KPIs not owned by the caller, unowned ones included', async () => {
    const { service, prisma } = build();
    await service.list({ view: 'others' }, user('hod', role_enum.HOD));
    expect(andOf(prisma)).toContainEqual({
      OR: [{ owner_user_id: null }, { owner_user_id: { not: 'hod' } }],
    });
  });

  it('hides deleted KPIs unless status=DELETED asks for them', async () => {
    const hidden = build();
    await hidden.service.list({}, user('hod', role_enum.HOD));
    expect(andOf(hidden.prisma)).toContainEqual({ status: { not: 'DELETED' } });

    const asked = build();
    await asked.service.list({ status: 'DELETED' }, user('hod', role_enum.HOD));
    expect(andOf(asked.prisma)).toContainEqual({ status: 'DELETED' });
  });

  it('scopes a HOD to their department, and counts with the same filter', async () => {
    const { service, prisma } = build();
    await service.list({}, user('hod', role_enum.HOD));
    const where = firstArg<ListQuery>(prisma.kpis.findMany as never).where;
    expect(JSON.stringify(where)).toContain(SALES);
    expect(firstArg<{ where: unknown }>(prisma.kpis.count as never).where).toEqual(where);
  });

  it('applies no department filter for the ADMIN role', async () => {
    const { service, prisma } = build({ scope: { unrestricted: true, departmentIds: [] } });
    await service.list({}, user('admin', role_enum.ADMIN));
    expect(andOf(prisma)[0]).toEqual({});
  });

  it('excludes Digital Marketing department for the MD office', async () => {
    const { service, prisma } = build({ scope: { unrestricted: true, departmentIds: [] } });
    (prisma.departments.findMany as unknown as { mockResolvedValueOnce: (val: unknown) => void }).mockResolvedValueOnce([
      { id: 'dm-dept-1' },
    ]);
    await service.list({}, user('md', role_enum.MD));
    expect(JSON.stringify(andOf(prisma)[0])).toContain('dm-dept-1');
  });

  it('paginates on the server and returns the page envelope', async () => {
    const { service, prisma } = build();
    prisma.kpis.count.mockResolvedValueOnce(45);
    const result = await service.list({ page: 3, limit: 10 }, user('hod', role_enum.HOD));
    const query = firstArg<ListQuery>(prisma.kpis.findMany as never);
    expect([query.skip, query.take]).toEqual([20, 10]);
    expect(result).toMatchObject({ total: 45, page: 3, limit: 10 });
  });
});

describe('KPI register behaviour', () => {
  const hod = user('hod', role_enum.HOD);
  const audited = (prisma: ReturnType<typeof build>['prisma']) =>
    prisma.audit_logs.create.mock.calls.map(([q]) => (q as { data: { action: string } }).data.action);

  it('refuses a second live KPI with the same name for the same owner and period', async () => {
    const { service, prisma } = build({ usersById: { hod: SALES } });
    prisma.kpis.findFirst.mockResolvedValueOnce({ id: 'other' });
    await expect(service.create(individual(), hod)).rejects.toThrow(/already covers this period/);
    expect(prisma.kpis.create).not.toHaveBeenCalled();
  });

  it('records who created a KPI', async () => {
    const { service, prisma } = build({ usersById: { hod: SALES } });
    await service.create(individual(), hod);
    expect(audited(prisma)).toEqual(['KPI_CREATED']);
  });

  it('records only the fields an edit really changed, old against new', async () => {
    const { service, prisma } = build({ kpi: kpiRow({ created_by_id: 'hod', name: 'Monthly sales', weight: new Prisma.Decimal(20), mode: 'BINARY', scoring_method: 'DIRECT', direction: null, unit_label: null, target_value: null }) as never });
    prisma.kpis.update.mockResolvedValue({} as never);
    await service.update('kpi-1', { name: 'Monthly sales', description: 'new text' } as never, hod);
    const call = prisma.audit_logs.create.mock.calls[0]![0] as { data: Record<string, string | undefined> };
    expect(call.data.action).toBe('KPI_UPDATED');
    expect(JSON.parse(call.data.new_value!)).toEqual({ description: 'new text' });
  });

  it('writes nothing when an edit changes nothing', async () => {
    const { service, prisma } = build({ kpi: kpiRow({ created_by_id: 'hod', mode: 'BINARY', scoring_method: 'DIRECT', direction: null, unit_label: null, target_value: null }) as never });
    prisma.kpis.update.mockResolvedValue({} as never);
    await service.update('kpi-1', { name: 'Monthly sales' } as never, hod);
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });

  it('reassigns an individual KPI, moves its department with it and keeps the old owner in the log', async () => {
    const { service, prisma } = build({
      kpi: kpiRow({ department_id: SALES }) as never,
      usersById: { 'emp-3': SALES },
      scope: { unrestricted: false, departmentIds: [SALES] },
    });
    prisma.kpis.update.mockResolvedValue({} as never);
    await service.reassignOwner('kpi-1', 'emp-3', hod);
    expect(firstArg<{ data: Record<string, unknown> }>(prisma.kpis.update).data).toMatchObject({
      owner_user_id: 'emp-3',
      department_id: SALES,
    });
    const logged = prisma.audit_logs.create.mock.calls[0]![0] as { data: Record<string, string | undefined> };
    expect(logged.data.action).toBe('KPI_OWNER_CHANGED');
    expect(JSON.parse(logged.data.old_value!)).toMatchObject({ owner_user_id: 'emp-1' });
  });

  it('will not reassign to someone outside the callers department, or as an employee', async () => {
    const outside = build({ kpi: kpiRow() as never, usersById: { 'emp-2': STORES }, scope: { unrestricted: false, departmentIds: [SALES] } });
    await expect(outside.service.reassignOwner('kpi-1', 'emp-2', hod)).rejects.toBeInstanceOf(ForbiddenException);
    const employee = build({ kpi: kpiRow({ created_by_id: 'emp-1' }) as never, usersById: { 'emp-3': SALES } });
    await expect(employee.service.reassignOwner('kpi-1', 'emp-3', user('emp-1', role_enum.EMPLOYEE))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('will not reassign a shared KPI', async () => {
    const { service } = build({ kpi: kpiRow({ scope: 'DEPARTMENT' }) as never, usersById: { 'emp-3': SALES } });
    await expect(service.reassignOwner('kpi-1', 'emp-3', hod)).rejects.toThrow(/individual/);
  });

  it('searches, filters and sorts on the server', async () => {
    const { service, prisma } = build();
    await service.list({ q: 'sales', mode: 'QUANTITATIVE', fy: 2026, sort: 'name', order: 'asc' }, hod);
    const query = firstArg<{ where: { AND: unknown[] }; orderBy: unknown[] }>(prisma.kpis.findMany);
    const text = JSON.stringify(query.where);
    expect(text).toContain('"name":{"contains":"sales","mode":"insensitive"}');
    expect(text).toContain('"mode":"QUANTITATIVE"');
    expect(text).toContain('"period_start":{"lte"');
    expect(query.orderBy[0]).toEqual({ name: 'asc' });
  });
});

describe('KPI analytics', () => {
  const mk = (id: string, over: Record<string, unknown> = {}) =>
    kpiRow({
      id,
      mode: 'QUANTITATIVE',
      direction: 'HIGHER_IS_BETTER',
      scoring_method: 'DIRECT',
      scoring_config: null,
      target_value: new Prisma.Decimal(100),
      baseline_value: null,
      department_id: SALES,
      created_at: new Date('2026-06-01'),
      period_start: new Date('2026-04-01'),
      period_end: new Date('2027-03-31'),
      ...over,
    });
  const upd = (kpi_id: string, actual: number, at = '2026-07-15') => ({
    id: `u-${kpi_id}`,
    kpi_id,
    actual_value: new Prisma.Decimal(actual),
    binary_done: null,
    rating: null,
    remarks: null,
    entered_by_id: 'emp-1',
    created_at: new Date(at),
  });

  function withKpis(rows: unknown[], updates: unknown[]) {
    const ctx = build({ scope: { unrestricted: false, departmentIds: [SALES] } });
    ctx.prisma.kpis.findMany.mockResolvedValue(rows as never);
    (ctx.prisma.kpi_updates.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(updates);
    return ctx;
  }

  it('separates meeting, below and not measured, and leaves unmeasured KPIs out of the average', async () => {
    const { service } = withKpis(
      [mk('a'), mk('b'), mk('c')],
      [upd('a', 120), upd('b', 40)],
    );
    const result = await service.analytics({ fy: 2026 }, user('hod', role_enum.HOD));
    expect(result.overview).toMatchObject({ active: 3, measured: 2, meeting: 1, below: 1, notMeasured: 1, averageAchievement: 80 });
  });

  it('does not treat a lower-is-better KPI like a higher-is-better one', async () => {
    const { service } = withKpis(
      [mk('low', { direction: 'LOWER_IS_BETTER', target_value: new Prisma.Decimal(4) })],
      [upd('low', 5)],
    );
    const result = await service.analytics({ fy: 2026 }, user('hod', role_enum.HOD));
    // Five hours against a four hour target is worse than target, not 125%.
    expect(result.top[0]!.achievement).toBeLessThan(100);
    expect(result.top[0]!.gap).toBe(1);
  });

  it('puts an unmeasured KPI near its end date in attention rather than counting it as zero', async () => {
    const { service } = withKpis([mk('c', { period_end: new Date(Date.now() + 3 * 86_400_000) })], []);
    const result = await service.analytics({ fy: 2026 }, user('hod', role_enum.HOD));
    expect(result.attention.map((k) => k.id)).toEqual(['c']);
    expect(result.attention[0]!.achievement).toBeNull();
  });

  it('builds the trend from the update that existed at each month end', async () => {
    const { service } = withKpis([mk('a')], [upd('a', 100, '2026-08-10'), upd('a', 50, '2026-05-10')]);
    const { trend } = await service.analytics({ fy: 2026 }, user('hod', role_enum.HOD));
    const by = Object.fromEntries(trend.map((t) => [t.label, t.averageAchievement]));
    expect(by['Apr 26']).toBeNull();
    expect(by['Jun 26']).toBe(50);
    expect(by['Aug 26']).toBe(100);
  });

  it('refuses a department outside the callers scope', async () => {
    const { service } = withKpis([], []);
    await expect(service.analytics({ department_id: STORES }, user('hod', role_enum.HOD))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('KPI review trail', () => {
  const hod = user('hod', role_enum.HOD);
  const actions = (prisma: ReturnType<typeof build>['prisma']) =>
    prisma.audit_logs.create.mock.calls.map(([q]) => (q as { data: Record<string, string> }).data);

  it('records approval, return for correction and deletion as different, readable events', async () => {
    for (const [to, label] of [['PUBLISHED', 'Approved'], ['DRAFT', 'Returned for correction'], ['DELETED', 'Deleted']] as const) {
      const { service, prisma } = build({
        kpi: kpiRow({ status: 'PENDING_APPROVAL', owner_user_id: 'emp-1', department_id: SALES }) as never,
        scope: { unrestricted: false, departmentIds: [SALES] },
      });
      prisma.kpis.findUnique.mockResolvedValueOnce(kpiRow({ status: 'PENDING_APPROVAL', owner_user_id: 'emp-1', department_id: SALES }) as never);
      await service.changeStatus('kpi-1', { status: to, reason: 'Needs the evidence attached' } as never, hod);
      const [entry] = actions(prisma);
      expect(entry).toMatchObject({ action: 'KPI_STATUS_CHANGED', entity: 'kpi', user_id: 'hod' });
      expect(JSON.parse(entry!.new_value!)).toMatchObject({ status: to, reason: 'Needs the evidence attached', description: label });
      expect(JSON.parse(entry!.old_value!)).toEqual({ status: 'PENDING_APPROVAL' });
    }
  });

  it('writes no audit row when the status moved on underneath, so a lost race leaves no false history', async () => {
    const { service, prisma } = build({
      kpi: kpiRow({ status: 'PENDING_APPROVAL', owner_user_id: 'emp-1', department_id: SALES }) as never,
      scope: { unrestricted: false, departmentIds: [SALES] },
    });
    prisma.kpis.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.changeStatus('kpi-1', { status: 'PUBLISHED' } as never, hod)).rejects.toThrow(/moved on/);
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });

  it('records a value entry with the previous value and the remark as its reason', async () => {
    const { service, prisma } = build({ kpi: kpiRow({ mode: 'QUANTITATIVE', owner_user_id: 'emp-1', status: 'PUBLISHED', evidence_required: false }) as never });
    (prisma.kpi_updates.findFirst as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ actual_value: new Prisma.Decimal(40), binary_done: null, rating: null });
    await service.recordUpdate('kpi-1', { actual_value: 55, remarks: 'Q2 close' } as never, user('emp-1', role_enum.EMPLOYEE));
    const [entry] = actions(prisma);
    expect(entry).toMatchObject({ action: 'KPI_VALUE_RECORDED', user_id: 'emp-1' });
    expect(JSON.parse(entry!.old_value!)).toMatchObject({ actual_value: 40 });
    expect(JSON.parse(entry!.new_value!)).toMatchObject({ actual_value: 55, reason: 'Q2 close' });
  });
});
