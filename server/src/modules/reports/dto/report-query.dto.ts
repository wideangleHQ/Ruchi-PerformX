import { Type } from 'class-transformer';
import {
  IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min,
} from 'class-validator';
import { kpi_mode_enum, kpi_status_enum, task_priority_enum, task_status_enum } from '@prisma/client';

export const REPORT_TYPES = [
  'organization',
  'employees',
  'kpis',
  'tasks',
  'participation',
  'leave',
  'leave-balances',
  'approvals',
  'audit',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/**
 * Query of the report routes. The filter names are the shared ones the
 * dashboards use, so the same URL means the same records on the screen, in the
 * preview and in the file.
 */
export class ReportQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(2020) @Max(2100)
  fy?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12)
  month?: number;

  @IsOptional() @IsDateString()
  from?: string;

  @IsOptional() @IsDateString()
  to?: string;

  @IsOptional() @IsUUID()
  department_id?: string;

  @IsOptional() @IsUUID()
  employee_id?: string;

  @IsOptional() @IsEnum(task_status_enum)
  status?: task_status_enum;

  /** Completed, pending or overdue: the split the dashboards count with. */
  @IsOptional() @IsIn(['completed', 'open', 'overdue'])
  state?: 'completed' | 'open' | 'overdue';

  @IsOptional() @IsEnum(task_priority_enum)
  priority?: task_priority_enum;

  @IsOptional() @IsEnum(kpi_status_enum)
  kpi_status?: kpi_status_enum;

  @IsOptional() @IsEnum(kpi_mode_enum)
  mode?: kpi_mode_enum;

  /** Audit report: search text, module label and action name. */
  @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @IsOptional() @IsString() @MaxLength(40)
  module?: string;

  @IsOptional() @IsString() @MaxLength(80) @Matches(/^[A-Z_]+$/)
  action?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number = 25;
}

export class ReportExportQueryDto extends ReportQueryDto {
  @IsIn(['xlsx', 'pdf', 'csv'])
  format!: 'xlsx' | 'pdf' | 'csv';
}
