import { describe, expect, it } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { leave_status_enum, role_enum } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { DepartmentScopeService } from '../../common/services/department-scope.service';
import { JwtPayload } from '../../common/types/jwt-payload.type';

import { LeaveService } from './leave.service';
import {
  countLeaveDays,
  financialYearOf,
  remainingDays,
  toDateKey,
} from './leave-days';

// August 2026 starts on a Saturday, so the 9th, 16th and 23rd are Sundays.
const MON = new Date(Date.UTC(2026, 7, 3));
const SAT = new Date(Date.UTC(2026, 7, 8));
const SUN = new Date(Date.UTC(2026, 7, 9));

describe('countLeaveDays', () => {
  const none: ReadonlySet<string> = new Set();

  it('counts an inclusive range', () => {
    expect(countLeaveDays(MON, SAT, none)).toBe(6);
  });

  it('excludes the weekly off', () => {
    // Monday to Sunday is seven days, of which the Sunday is not one.
    expect(countLeaveDays(MON, SUN, none)).toBe(6);
  });

  it('excludes holidays', () => {
    const holidays = new Set([
      toDateKey(new Date(Date.UTC(2026, 7, 5))),
      toDateKey(new Date(Date.UTC(2026, 7, 6))),
    ]);
    expect(countLeaveDays(MON, SUN, holidays)).toBe(4);
  });

  it('does not double subtract a holiday that lands on a weekly off', () => {
    const holidays = new Set([toDateKey(SUN)]);
    expect(countLeaveDays(MON, SUN, holidays)).toBe(6);
  });

  it('returns zero when the whole range is offs and holidays', () => {
    const holidays = new Set([toDateKey(SAT)]);
    expect(countLeaveDays(SAT, SUN, holidays)).toBe(0);
  });

  it('returns zero when the range is inverted', () => {
    expect(countLeaveDays(SUN, MON, none)).toBe(0);
  });
});

describe('financialYearOf', () => {
  it('names a year by the April it starts in', () => {
    expect(financialYearOf(new Date(Date.UTC(2026, 3, 1)))).toBe(2026);
    expect(financialYearOf(new Date(Date.UTC(2026, 7, 16)))).toBe(2026);
  });

  it('puts January to March in the previous financial year', () => {
    expect(financialYearOf(new Date(Date.UTC(2026, 2, 31)))).toBe(2025);
    expect(financialYearOf(new Date(Date.UTC(2026, 0, 1)))).toBe(2025);
  });
});

describe('remainingDays', () => {
  it('adds the carry forward and subtracts what is used', () => {
    expect(
      remainingDays({ entitled: 12, used: 3.5, carried_over: 2 }),
    ).toBe(10.5);
  });

  it('handles fractional leave balances and entitlements with 2 decimal places precision', () => {
    expect(
      remainingDays({ entitled: 11.5, used: 2.25, carried_over: 0 }),
    ).toBe(9.25);

    expect(
      remainingDays({ entitled: 8.63, used: 1.25, carried_over: 2.5 }),
    ).toBe(9.88);
  });

  it('does not automatically mix compensated_to_key_date into remaining days', () => {
    expect(
      remainingDays({
        entitled: 10,
        used: 2,
        carried_over: 1,
        compensated_to_key_date: 5,
      }),
    ).toBe(9);
  });
});

// ---------------------------------------------------------------------------
// The balance transactions.
//
// These run against a hand-rolled in-memory Prisma double rather than a
// database, because what is being tested is the guard in the `where` clause and
// the increment, not Postgres. The double counts every write to the balance, so
// a second approval that slipped through would show up as two deductions rather
// than as a passing test.

type FakeApplication = {
  id: string;
  user_id: string;
  leave_type_id: string;
  status: leave_status_enum;
  days_count: number;
  start_date: Date;
  end_date: Date;
  manager_id: string | null;
  approved_by_id: string | null;
};

function makeDouble(application: FakeApplication, used: number) {
  const audit: Record<string, string>[] = [];
  const state = {
    audit,
    application: { ...application },
    balance: { user_id: application.user_id, leave_type_id: application.leave_type_id, year: 2026, entitled: 12, used, carried_over: 0 },
    deductions: 0,
    credits: 0,
  };

  const leave_applications = {
    findUnique: () => Promise.resolve({ ...state.application }),
    updateMany: ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      if (where.status && where.status !== state.application.status) {
        return Promise.resolve({ count: 0 });
      }
      if (where.user_id && where.user_id !== state.application.user_id) {
        return Promise.resolve({ count: 0 });
      }
      Object.assign(state.application, data);
      return Promise.resolve({ count: 1 });
    },
  };

  const leave_type = {
    id: application.leave_type_id,
    name: 'Casual Leave',
    is_paid: true,
    requires_proof: false,
    is_active: true,
    annual_entitlement: 12,
    carry_forward: false,
    max_carry_forward: 0,
  };

  const leave_balances = {
    findUnique: () => Promise.resolve({ ...state.balance }),
    update: ({ data }: { data: { used: { increment?: number; decrement?: number } } }) => {
      if (data.used.increment !== undefined) {
        state.balance.used += data.used.increment;
        state.deductions += 1;
      }
      if (data.used.decrement !== undefined) {
        state.balance.used -= data.used.decrement;
        state.credits += 1;
      }
      return Promise.resolve({ ...state.balance });
    },
  };

  const client = {
    leave_applications,
    leave_balances,
    leave_types: {
      findUnique: () => Promise.resolve(leave_type),
      findMany: () => Promise.resolve([leave_type]),
    },
    users: { findMany: () => Promise.resolve([]) },
    audit_logs: { create: (args: unknown) => { audit.push((args as { data: Record<string, string> }).data); return Promise.resolve({}); } },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(client),
  };

  return { state, client };
}

/** A test double is the one place a cast is the honest description. */
function makeService(client: unknown) {
  const notifications = {
    notify: () => Promise.resolve(undefined),
    notifyMany: () => Promise.resolve([]),
  } as unknown as NotificationsService;

  const scope = {
    resolveDepartmentScope: () =>
      Promise.resolve({ unrestricted: true, departmentIds: [] }),
  } as unknown as DepartmentScopeService;

  return new LeaveService(client as PrismaService, notifications, scope);
}

const hrUser: JwtPayload = {
  sub: 'hr-user',
  username: 'hr',
  role: role_enum.HR,
  departmentId: null,
  departmentIds: [],
  canAccessCareerHR: false,
};

const pendingApplication: FakeApplication = {
  id: 'app-1',
  user_id: 'employee-1',
  leave_type_id: 'type-1',
  status: leave_status_enum.PENDING,
  days_count: 3,
  start_date: new Date(Date.UTC(2026, 7, 3)),
  end_date: new Date(Date.UTC(2026, 7, 5)),
  manager_id: 'hod-1',
  approved_by_id: null,
};

describe('approval deducts the balance exactly once', () => {
  it('deducts on the first approval', async () => {
    const { state, client } = makeDouble(pendingApplication, 0);
    await makeService(client).approve('app-1', {}, hrUser);

    expect(state.application.status).toBe(leave_status_enum.APPROVED);
    expect(state.deductions).toBe(1);
    expect(state.balance.used).toBe(3);
  });

  it('rejects a second, concurrent approval instead of deducting twice', async () => {
    const { state, client } = makeDouble(pendingApplication, 0);
    const service = makeService(client);

    await service.approve('app-1', {}, hrUser);
    await expect(
      service.approve('app-1', {}, { ...hrUser, sub: 'md-user', role: role_enum.MD }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(state.deductions).toBe(1);
    expect(state.balance.used).toBe(3);
  });
});

describe('HR cancellation credits the balance exactly once', () => {
  const approved: FakeApplication = {
    ...pendingApplication,
    status: leave_status_enum.APPROVED,
    approved_by_id: 'hod-1',
  };

  it('credits back what was deducted', async () => {
    const { state, client } = makeDouble(approved, 3);
    await makeService(client).hrCancel(
      'app-1',
      { cancellation_reason: 'Project deadline moved' },
      hrUser,
    );

    expect(state.application.status).toBe(leave_status_enum.CANCELLED);
    expect(state.credits).toBe(1);
    expect(state.balance.used).toBe(0);
  });

  it('does not credit twice when two HR users cancel together', async () => {
    const { state, client } = makeDouble(approved, 3);
    const service = makeService(client);

    await service.hrCancel('app-1', { cancellation_reason: 'first' }, hrUser);
    await expect(
      service.hrCancel('app-1', { cancellation_reason: 'second' }, {
        ...hrUser,
        sub: 'hr-user-2',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(state.credits).toBe(1);
    expect(state.balance.used).toBe(0);
  });
});

describe('role-based leave visibility', () => {
  it('forbids an ordinary EMPLOYEE from querying others applications', async () => {
    const employeeUser: JwtPayload = {
      sub: 'emp-1',
      username: 'emp1',
      role: role_enum.EMPLOYEE,
      departmentId: 'dept-1',
      departmentIds: ['dept-1'],
      canAccessCareerHR: false,
    };
    const { client } = makeDouble(pendingApplication, 0);
    const service = makeService(client);

    await expect(service.findOthers(employeeUser, {})).rejects.toThrow(
      "Employees are not authorized to view others' leaves",
    );
  });
});

describe('approval cannot overdraw the balance', () => {
  it('refuses when the deduction would take a paid balance below zero', async () => {
    // entitled 12, 11 used, this application is 3 days
    const { client } = makeDouble(pendingApplication, 11);
    await expect(makeService(client).approve('app-1', {}, hrUser)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('allows an approval that lands exactly on zero', async () => {
    const { state, client } = makeDouble(pendingApplication, 9);
    await makeService(client).approve('app-1', {}, hrUser);
    expect(state.balance.used).toBe(12);
  });
});

describe('applying for leave', () => {
  const employee: JwtPayload = { ...hrUser, sub: 'employee-1', role: role_enum.EMPLOYEE };

  function applyDouble(pendingDays: number) {
    const { client } = makeDouble(pendingApplication, 0);
    const c = client as unknown as Record<string, any>;
    c.users = {
      findUnique: () =>
        Promise.resolve({ id: 'employee-1', department_id: null, reporting_to_id: null, is_active: true }),
      findFirst: () =>
        Promise.resolve({ id: 'employee-1', department_id: null, reporting_to_id: null, is_active: true }),
      findMany: () => Promise.resolve([]),
    };
    c.holidays = { findMany: () => Promise.resolve([]) };
    c.hod_departments = { findFirst: () => Promise.resolve(null) };
    c.leave_applications.findFirst = () => Promise.resolve(null);
    c.leave_applications.aggregate = () => Promise.resolve({ _sum: { days_count: pendingDays } });
    c.leave_applications.create = ({ data }: { data: unknown }) => Promise.resolve({ id: 'new', ...(data as object) });
    return client;
  }

  const dto = (start: string, end: string) =>
    ({ leave_type_id: 'type-1', start_date: start, end_date: end, reason: 'family' }) as never;

  async function failures(client: unknown, start: string, end: string) {
    try {
      await makeService(client).create(dto(start, end), employee);
    } catch (error) {
      return JSON.stringify((error as { getResponse(): unknown }).getResponse());
    }
    return '';
  }

  it('counts pending applications against the balance', async () => {
    // 12 entitled, nothing used, 11 days already pending; Monday-Wednesday is 3
    await expect(failures(applyDouble(11), '2026-08-03', '2026-08-05')).resolves.toMatch(
      /after 11 pending/,
    );
  });

  it('rejects dates outside FY 2026-27', async () => {
    await expect(failures(applyDouble(0), '2027-04-05', '2027-04-06')).resolves.toMatch(
      /FY 2026-27/,
    );
  });
});

describe('leave reports stay inside FY 2026-27', () => {
  it('refuses a month of another financial year', async () => {
    const service = makeService({});
    await expect(service.monthlyReport({ month: 3, year: 2026 })).rejects.toThrow(/FY 2026-27/);
    await expect(service.monthlyReport({ month: 4, year: 2027 })).rejects.toThrow(/FY 2026-27/);
  });
});

describe('leave decisions leave a trail', () => {
  it('records an approval with the approver, the days and the remark', async () => {
    const { state, client } = makeDouble(pendingApplication, 0);
    await makeService(client).approve('app-1', { remark: 'Enjoy' }, hrUser);
    expect(state.audit).toHaveLength(1);
    expect(state.audit[0]).toMatchObject({ user_id: 'hr-user', action: 'LEAVE_APPROVED', entity: 'leave', entity_id: 'app-1' });
    expect(JSON.parse(state.audit[0]!.new_value!)).toMatchObject({ status: 'APPROVED', approver_role: 'HR', reason: 'Enjoy' });
  });

  it('records a rejection with its reason, and a second click leaves no second entry', async () => {
    const { state, client } = makeDouble(pendingApplication, 0);
    const service = makeService(client);
    await service.reject('app-1', { remark: 'Overlaps the audit week' }, hrUser);
    await expect(service.reject('app-1', { remark: 'again' }, hrUser)).rejects.toBeInstanceOf(ConflictException);
    expect(state.audit.map((a) => a.action)).toEqual(['LEAVE_REJECTED']);
    expect(JSON.parse(state.audit[0]!.new_value!).reason).toBe('Overlaps the audit week');
  });

  it('records a withdrawal by the applicant, and an HR cancellation with the credit', async () => {
    const own = makeDouble(pendingApplication, 0);
    await makeService(own.client).cancelOwn('app-1', { ...hrUser, sub: 'employee-1', role: role_enum.EMPLOYEE });
    expect(own.state.audit.map((a) => a.action)).toEqual(['LEAVE_WITHDRAWN']);

    const hr = makeDouble({ ...pendingApplication, status: leave_status_enum.APPROVED }, 3);
    await makeService(hr.client).hrCancel('app-1', { cancellation_reason: 'Plans changed' }, hrUser);
    expect(hr.state.audit.map((a) => a.action)).toEqual(['LEAVE_CANCELLED_BY_HR']);
    expect(JSON.parse(hr.state.audit[0]!.new_value!)).toMatchObject({ days_credited: 3, reason: 'Plans changed' });
  });
});
