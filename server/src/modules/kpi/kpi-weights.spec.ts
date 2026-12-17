import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma, role_enum } from '@prisma/client';

import { KpiService } from './kpi.service';
import { TOTAL_CENTS, describeSet, equalSplitCents, rebalanceSet, saveDistribution } from './kpi-weights';
import { JwtPayload } from '../../common/types/jwt-payload.type';

type Row = { id: string; name: string; weight: Prisma.Decimal; weight_customized: boolean };

const rows = (weights: number[], customized = false): Row[] =>
  weights.map((w, i) => ({
    id: `k${i + 1}`,
    name: `KPI ${i + 1}`,
    weight: new Prisma.Decimal(w),
    weight_customized: customized,
  }));

/** An in-memory kpis table that records the order of lock and writes. */
function fakeTx(initial: Row[]) {
  const table = initial.map((r) => ({ ...r }));
  const calls: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async () => {
      calls.push('lock');
      return [];
    }),
    kpis: {
      findMany: vi.fn(async () => {
        calls.push('read');
        return table.map((r) => ({ ...r }));
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> & { weight?: number } }) => {
        calls.push('write');
        const row = table.find((r) => r.id === where.id)!;
        if (data.weight !== undefined) row.weight = new Prisma.Decimal(data.weight);
        if (data.weight_customized !== undefined) row.weight_customized = data.weight_customized;
      }),
    },
  };
  const total = () => table.reduce((sum, r) => sum + Math.round(Number(r.weight) * 100), 0);
  return { tx, db: tx as never, table, calls, total };
}

const D = new Date('2026-10-01');
const E = new Date('2026-10-31');

describe('equalSplitCents', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 9, 10, 13, 100])('splits 100 across %i KPIs and totals exactly 100.00', (n) => {
    const shares = equalSplitCents(n);
    expect(shares).toHaveLength(n);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(TOTAL_CENTS);
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
  });

  it('matches the specified examples, extra hundredths going to the earliest KPIs', () => {
    expect(equalSplitCents(1)).toEqual([10000]);
    expect(equalSplitCents(2)).toEqual([5000, 5000]);
    expect(equalSplitCents(3)).toEqual([3334, 3333, 3333]);
    expect(equalSplitCents(5)).toEqual([2000, 2000, 2000, 2000, 2000]);
    expect(equalSplitCents(6)).toEqual([1667, 1667, 1667, 1667, 1666, 1666]);
  });
});

describe('rebalanceSet', () => {
  it('gives a first KPI 100', async () => {
    const f = fakeTx(rows([0]));
    await rebalanceSet(f.db, 'emp', D, E);
    expect(Number(f.table[0]!.weight)).toBe(100);
  });

  it.each([2, 5, 6])('splits %i KPIs equally to exactly 100', async (n) => {
    const f = fakeTx(rows(Array(n).fill(0)));
    await rebalanceSet(f.db, 'emp', D, E);
    expect(f.total()).toBe(TOTAL_CENTS);
  });

  it('takes the owner lock before reading or writing', async () => {
    const f = fakeTx(rows([0, 0]));
    await rebalanceSet(f.db, 'emp', D, E);
    expect(f.calls[0]).toBe('lock');
    expect(f.calls.indexOf('lock')).toBeLessThan(f.calls.indexOf('read'));
    expect(f.calls.indexOf('read')).toBeLessThan(f.calls.indexOf('write'));
  });

  it('leaves a customized set untouched when a KPI is added at 0', async () => {
    const f = fakeTx([...rows([30, 25, 20, 15, 10], true), { id: 'k6', name: 'New', weight: new Prisma.Decimal(0), weight_customized: false }]);
    const moved = await rebalanceSet(f.db, 'emp', D, E);
    expect(moved).toEqual([]);
    expect(f.table.map((r) => Number(r.weight))).toEqual([30, 25, 20, 15, 10, 0]);
    expect(describeSet(f.table)).toEqual({ total: 100, customized: true, needs_review: true });
  });

  it('writes nothing when every KPI is already at its share', async () => {
    const f = fakeTx(rows([50, 50]));
    expect(await rebalanceSet(f.db, 'emp', D, E)).toEqual([]);
    expect(f.tx.kpis.update).not.toHaveBeenCalled();
  });
});

describe('describeSet', () => {
  it('flags a customized set that no longer totals 100 as needing review', () => {
    expect(describeSet(rows([30, 25, 20, 15], true))).toEqual({ total: 90, customized: true, needs_review: true });
  });

  it('flags a customized set holding an unweighed KPI at 0', () => {
    expect(describeSet(rows([60, 40, 0], true))).toMatchObject({ total: 100, needs_review: true });
  });

  it('does not flag a system set, which the system re-splits itself', () => {
    expect(describeSet(rows([40]))).toMatchObject({ customized: false, needs_review: false });
  });
});

describe('saveDistribution', () => {
  const save = (f: ReturnType<typeof fakeTx>, weights: number[], ids = ['k1', 'k2', 'k3', 'k4', 'k5']) =>
    saveDistribution(f.db, 'emp', D, E, ids.map((kpi_id, i) => ({ kpi_id, weight: weights[i]! })));

  it('accepts 30+25+20+15+10, marks the set customized, and reports what moved', async () => {
    const f = fakeTx(rows([20, 20, 20, 20, 20]));
    const changes = await save(f, [30, 25, 20, 15, 10]);
    expect(f.table.map((r) => Number(r.weight))).toEqual([30, 25, 20, 15, 10]);
    expect(f.table.every((r) => r.weight_customized)).toBe(true);
    expect(changes).toHaveLength(4);
    expect(changes[0]).toMatchObject({ id: 'k1', before: 20, after: 30 });
  });

  it('rejects 105 and writes nothing', async () => {
    const f = fakeTx(rows([20, 20, 20, 20, 20]));
    await expect(save(f, [30, 25, 20, 15, 15])).rejects.toThrow('total 105%');
    expect(f.tx.kpis.update).not.toHaveBeenCalled();
  });

  it('rejects a short total', async () => {
    const f = fakeTx(rows([20, 20, 20, 20, 20]));
    await expect(save(f, [30, 25, 20, 15, 5])).rejects.toThrow('total 95%');
  });

  it.each([[-5], [0], [100.01]])('rejects the out of range weight %s', async (bad) => {
    const f = fakeTx(rows([50, 50]));
    await expect(
      saveDistribution(f.db, 'emp', D, E, [{ kpi_id: 'k1', weight: bad }, { kpi_id: 'k2', weight: 100 - bad }]),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(f.tx.kpis.update).not.toHaveBeenCalled();
  });

  it('rejects a partial set, an unknown KPI, and a repeated KPI', async () => {
    const f = fakeTx(rows([50, 50]));
    await expect(saveDistribution(f.db, 'emp', D, E, [{ kpi_id: 'k1', weight: 100 }])).rejects.toThrow('cover every active KPI');
    await expect(
      saveDistribution(f.db, 'emp', D, E, [{ kpi_id: 'k1', weight: 50 }, { kpi_id: 'other', weight: 50 }]),
    ).rejects.toThrow('cover every active KPI');
    await expect(
      saveDistribution(f.db, 'emp', D, E, [{ kpi_id: 'k1', weight: 50 }, { kpi_id: 'k1', weight: 50 }]),
    ).rejects.toThrow('more than once');
    expect(f.tx.kpis.update).not.toHaveBeenCalled();
  });

  it('accepts a thirds split that only totals 100 through the hundredths', async () => {
    const f = fakeTx(rows([34, 33, 33]));
    await saveDistribution(f.db, 'emp', D, E, [
      { kpi_id: 'k1', weight: 33.34 },
      { kpi_id: 'k2', weight: 33.33 },
      { kpi_id: 'k3', weight: 33.33 },
    ]);
    expect(f.total()).toBe(TOTAL_CENTS);
  });
});

// ---------------------------------------------------------------- service

const SALES = 'sales';
const STORES = 'stores';
const DM = 'dm';

const who = (sub: string, role: role_enum): JwtPayload => ({
  sub,
  role,
  username: sub,
  departmentId: null,
  departmentIds: [],
  canAccessCareerHR: false,
});

function build(scope = { unrestricted: false, departmentIds: [SALES] }) {
  const table = rows([50, 50]);
  const f = fakeTx(table);
  const users: Record<string, { id: string; department_id: string; departments: { name: string } }> = {
    emp: { id: 'emp', department_id: SALES, departments: { name: 'Sales' } },
    other: { id: 'other', department_id: STORES, departments: { name: 'Stores' } },
    dm: { id: 'dm', department_id: DM, departments: { name: 'Digital Marketing' } },
  };
  const prisma = {
    users: { findFirst: vi.fn(async ({ where }: { where: { id: string } }) => users[where.id] ?? null) },
    kpis: { findMany: f.tx.kpis.findMany, update: f.tx.kpis.update },
    audit_logs: { create: vi.fn(async (_q: unknown) => ({})) },
    $queryRaw: f.tx.$queryRaw,
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const service = new KpiService(
    prisma as never,
    { resolveDepartmentScope: vi.fn(async () => scope) } as never,
    { notifyMany: vi.fn() } as never,
  );
  return { service, prisma, f };
}

const body = (weights: [number, number]) => ({
  period_start: '2026-10-01',
  period_end: '2026-10-31',
  weights: [
    { kpi_id: 'k1', weight: weights[0] },
    { kpi_id: 'k2', weight: weights[1] },
  ],
});

describe('KpiService.setWeights authorization', () => {
  it('lets a HOD edit an employee in their department and audits each change', async () => {
    const { service, prisma, f } = build();
    await service.setWeights('emp', body([70, 30]), who('hod', role_enum.HOD));
    expect(f.table.map((r) => Number(r.weight))).toEqual([70, 30]);
    const actions = prisma.audit_logs.create.mock.calls.map((c) => (c[0] as { data: { action: string; user_id: string } }).data);
    expect(actions).toHaveLength(2);
    expect(actions.every((a) => a.action === 'KPI_WEIGHT_SET' && a.user_id === 'hod')).toBe(true);
  });

  it('refuses a HOD outside their departments, before reading any KPI', async () => {
    const { service, f } = build();
    await expect(service.setWeights('other', body([70, 30]), who('hod', role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.tx.kpis.findMany).not.toHaveBeenCalled();
  });

  it.each([role_enum.EMPLOYEE, role_enum.PA, role_enum.DEPARTMENT_CONTROLLER, role_enum.PURCHASE_HEAD])(
    'refuses the %s role even when asked directly',
    async (role) => {
      const { service, f } = build({ unrestricted: true, departmentIds: [] } as never);
      await expect(service.setWeights('emp', body([70, 30]), who('x', role))).rejects.toBeInstanceOf(ForbiddenException);
      expect(f.tx.kpis.update).not.toHaveBeenCalled();
    },
  );

  it('refuses anyone editing their own weights', async () => {
    const { service } = build({ unrestricted: true, departmentIds: [] } as never);
    await expect(service.setWeights('emp', body([70, 30]), who('emp', role_enum.HOD))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets the MD reach any department except Digital Marketing, as everywhere else', async () => {
    const { service } = build({ unrestricted: true, departmentIds: [] } as never);
    await service.setWeights('other', body([60, 40]), who('md', role_enum.MD));
    await expect(service.setWeights('dm', body([60, 40]), who('md', role_enum.MD))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('answers 404 for an unknown employee and leaves an invalid total unsaved', async () => {
    const { service, f } = build();
    await expect(service.setWeights('ghost', body([70, 30]), who('hod', role_enum.HOD))).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.setWeights('emp', body([70, 40]), who('hod', role_enum.HOD))).rejects.toThrow('total 110%');
    expect(f.table.map((r) => Number(r.weight))).toEqual([50, 50]);
  });
});
