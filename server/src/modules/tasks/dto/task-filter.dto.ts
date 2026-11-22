import { ArrayMaxSize, IsArray, IsEnum, IsIn, IsOptional, IsString, IsUUID, IsDateString, IsInt, Min, Max } from 'class-validator';
import { task_status_enum , task_priority_enum, task_type_enum } from '@prisma/client';
import { Transform, Type } from 'class-transformer';

export class TaskFilterDto {
  @IsOptional()
  @IsEnum(task_status_enum)
  status?: task_status_enum;

  @IsOptional()
  @IsEnum(task_priority_enum)
  priority?: task_priority_enum;

  @IsOptional()
  @IsEnum(task_type_enum)
  taskType?: task_type_enum;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsUUID()
  assignedToId?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  /** The department the task sits in now. Dashboard counts group by this, so drilldowns use it. */
  @IsOptional()
  @IsUUID()
  ownerDepartmentId?: string;

  /**
   * Several current departments at once, comma separated. A dashboard that
   * leaves some departments out of its totals links here with the ones it
   * counted, so the list it opens adds up to the number it showed.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value))
  @IsArray()
  @ArrayMaxSize(60)
  @IsUUID('all', { each: true })
  ownerDepartmentIds?: string[];

  /** The same completed / pending / overdue split the dashboards count with. */
  @IsOptional()
  @IsIn(['completed', 'open', 'overdue'])
  state?: 'completed' | 'open' | 'overdue';

  @IsOptional()
  @IsDateString()
  createdFrom?: string;

  @IsOptional()
  @IsDateString()
  createdTo?: string;

  @IsOptional()
  @IsDateString()
  dueBefore?: string;

  @IsOptional()
  @IsDateString()
  dueAfter?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
