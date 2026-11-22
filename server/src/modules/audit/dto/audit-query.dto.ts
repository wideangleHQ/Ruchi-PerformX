import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

/** Query of `GET /audit`. Every filter is optional and they combine. */
export class AuditQueryDto {
  /** Action, record type, actor name, or a record id; also searches the recorded values. */
  @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  /** A module label as `GET /audit` returns it, e.g. `KPI` or `Leave`. */
  @IsOptional() @IsString() @MaxLength(40)
  module?: string;

  @IsOptional() @IsString() @MaxLength(60) @Matches(/^[a-z_]+$/)
  entity?: string;

  /** With `entity`, the history of one record. */
  @IsOptional() @IsUUID()
  entity_id?: string;

  @IsOptional() @IsString() @MaxLength(80) @Matches(/^[A-Z_]+$/)
  action?: string;

  /** The person who acted. */
  @IsOptional() @IsUUID()
  user_id?: string;

  /** The department of the person who acted. */
  @IsOptional() @IsUUID()
  department_id?: string;

  @IsOptional() @IsDateString()
  from?: string;

  @IsOptional() @IsDateString()
  to?: string;

  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  include_reads?: boolean;

  @IsOptional() @IsIn(['at', 'action'])
  sort?: 'at' | 'action';

  @IsOptional() @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number = 25;
}
