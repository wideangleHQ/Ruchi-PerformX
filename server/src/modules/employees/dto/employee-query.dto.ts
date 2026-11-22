import { Transform, Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { role_enum } from '@prisma/client';

import { ScoreQueryDto } from '../../scoring/dto/score-query.dto';

/** Query of `GET /employees`. Every filter is optional. */
export class EmployeeListQueryDto {
  /** Name, username or personnel number, case-insensitive. */
  @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @IsOptional() @IsUUID()
  department_id?: string;

  @IsOptional() @IsEnum(role_enum)
  role?: role_enum;

  @IsOptional() @IsIn(['true', 'false'])
  active?: 'true' | 'false';

  @IsOptional() @IsIn(['name', 'department', 'role', 'joined'])
  sort?: 'name' | 'department' | 'role' | 'joined' = 'name';

  @IsOptional() @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc' = 'asc';

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit?: number = 20;
}

/** Query of `GET /employees/:id`: the month the score breakdown is for, and the history length. */
export class EmployeeProfileQueryDto extends ScoreQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(24)
  @Transform(({ value }) => value)
  months?: number = 12;
}
