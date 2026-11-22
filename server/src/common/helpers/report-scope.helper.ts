import { PrismaService } from '../../prisma/prisma.service';
import { DepartmentScopeService } from '../services/department-scope.service';
import { JwtPayload } from '../types/jwt-payload.type';
import { isDigitalMarketingDepartment, isRestrictedFromDigitalMarketing } from './department-restriction.helper';
import { FINANCIAL_YEAR_START_MONTH, financialYearOf } from '../../modules/leave/leave-days';

const DAY_MS = 86_400_000;

/**
 * The departments a caller's reports and audit views may cover: their scope,
 * minus Digital Marketing for MD, EA and PA, the exclusion the dashboards and
 * scoring already apply.
 */
export async function visibleDepartments(
  prisma: PrismaService,
  scopeService: DepartmentScopeService,
  user: JwtPayload,
): Promise<{ id: string; name: string }[]> {
  const scope = await scopeService.resolveDepartmentScope(user);
  const rows = await prisma.departments.findMany({
    where: scope.unrestricted ? {} : { id: { in: scope.departmentIds } },
    select: { id: true, name: true },
    orderBy: [{ sort_order: 'asc' }, { name: 'asc' }],
  });
  return isRestrictedFromDigitalMarketing(user.role) ? rows.filter((d) => !isDigitalMarketingDepartment(d.name)) : rows;
}

export interface PeriodInput {
  fy?: number;
  month?: number;
  from?: string;
  to?: string;
}

export interface Period {
  fy: number;
  /** Inclusive start. */
  start: Date;
  /** Exclusive end. */
  end: Date;
  /** `YYYY-MM-DD`, inclusive both ends, for the places that take dates. */
  from: string;
  to: string;
}

const day = (value: string) => new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The window a filter set means, the one rule every report, dashboard and list
 * shares: a custom range (both ends, at most two years) beats a month of a
 * financial year, which beats the whole financial year, which defaults to the
 * current one. A financial year is named by the year it starts in; it runs
 * 1 April to 31 March.
 *
 * Throws a plain Error with a sentence for a half range, a backwards range or
 * an enormous one; callers turn it into a 400.
 */
export function resolvePeriod(input: PeriodInput, now = new Date()): Period {
  const fy = input.fy ?? financialYearOf(now);
  let start = new Date(Date.UTC(fy, FINANCIAL_YEAR_START_MONTH, 1));
  let end = new Date(Date.UTC(fy + 1, FINANCIAL_YEAR_START_MONTH, 1));
  if (input.month) {
    const year = input.month >= FINANCIAL_YEAR_START_MONTH + 1 ? fy : fy + 1;
    start = new Date(Date.UTC(year, input.month - 1, 1));
    end = new Date(Date.UTC(year, input.month, 1));
  }
  if (input.from || input.to) {
    if (!input.from || !input.to) throw new Error('A date range needs both from and to');
    const first = day(input.from);
    const last = day(input.to);
    if (last < first) throw new Error('The range ends before it starts');
    if (last.getTime() - first.getTime() > 366 * 2 * DAY_MS) throw new Error('A range can span at most two years');
    start = first;
    end = new Date(last.getTime() + DAY_MS);
  }
  return { fy, start, end, from: iso(start), to: iso(new Date(end.getTime() - DAY_MS)) };
}
