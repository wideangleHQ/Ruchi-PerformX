import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

/** Query of `GET /dashboard/analytics`. Every filter is optional. */
export class DashboardAnalyticsQueryDto {
  /** The year the financial year starts in; 2026 is FY 2026-27. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(2020) @Max(2100)
  fy?: number;

  /** Calendar month 1-12 inside that financial year. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12)
  month?: number;

  @IsOptional() @IsUUID()
  department_id?: string;

  @IsOptional() @IsUUID()
  employee_id?: string;

  @IsOptional() @IsIn(['open', 'completed', 'overdue'])
  status?: 'open' | 'completed' | 'overdue';

  @IsOptional() @IsIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

  /** A custom range, `YYYY-MM-DD`, inclusive. Replaces the financial year and month when both are given. */
  @IsOptional() @IsDateString()
  from?: string;

  @IsOptional() @IsDateString()
  to?: string;
}
