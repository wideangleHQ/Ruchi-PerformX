import { Type } from 'class-transformer';
import {
  ArrayUnique, IsArray, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min,
} from 'class-validator';

import { PRIORITIES, STAGES } from '../rnd-experiment-rules';

export class CreateExperimentDto {
  /** An R&D project (`projects.is_rnd`). */
  @IsUUID()
  projectId!: string;

  @IsNotEmpty() @IsString() @MaxLength(255)
  title!: string;

  @IsNotEmpty() @IsString() @MaxLength(4000)
  objective!: string;

  @IsNotEmpty() @IsString() @MaxLength(4000)
  hypothesis!: string;

  @IsNotEmpty() @IsString() @MaxLength(4000)
  expectedOutcome!: string;

  @IsOptional() @IsIn(PRIORITIES as unknown as string[])
  priority?: string;

  @IsUUID()
  ownerId!: string;

  @IsOptional() @IsArray() @ArrayUnique() @IsUUID(undefined, { each: true })
  memberIds?: string[];

  @IsOptional() @IsDateString()
  startDate?: string;

  @IsOptional() @IsDateString()
  dueDate?: string;
}

/** Plan fields change any time; the write-up fields only while it is not under review. */
export class UpdateExperimentDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(255)
  title?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  objective?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  hypothesis?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  expectedOutcome?: string;

  @IsOptional() @IsIn(PRIORITIES as unknown as string[])
  priority?: string;

  @IsOptional() @IsUUID()
  ownerId?: string;

  @IsOptional() @IsDateString()
  startDate?: string;

  @IsOptional() @IsDateString()
  dueDate?: string;

  @IsOptional() @IsString() @MaxLength(8000)
  findings?: string;

  @IsOptional() @IsString() @MaxLength(8000)
  observations?: string;

  @IsOptional() @IsString() @MaxLength(8000)
  conclusion?: string;
}

export class MoveStageDto {
  @IsIn(STAGES as unknown as string[])
  stage!: string;

  @IsOptional() @IsString() @MaxLength(2000)
  note?: string;
}

export class ExperimentUpdateDto {
  @IsNotEmpty() @IsString() @MaxLength(4000)
  note!: string;
}

export class ExperimentMembersDto {
  @IsArray() @ArrayUnique() @IsUUID(undefined, { each: true })
  memberIds!: string[];
}

export class ReviewExperimentDto {
  @IsIn(['APPROVE', 'RETURN', 'REJECT'])
  action!: 'APPROVE' | 'RETURN' | 'REJECT';

  @IsOptional() @IsString() @MaxLength(2000)
  comment?: string;
}

export class ExperimentListQueryDto {
  @IsOptional() @IsUUID()
  project_id?: string;

  @IsOptional() @IsIn(STAGES as unknown as string[])
  stage?: string;

  @IsOptional() @IsIn(PRIORITIES as unknown as string[])
  priority?: string;

  @IsOptional() @IsUUID()
  owner_id?: string;

  @IsOptional() @IsIn(['DRAFT', 'SUBMITTED', 'APPROVED', 'RETURNED', 'REJECTED'])
  review_state?: string;

  @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @IsOptional() @IsIn(['updated', 'due', 'title', 'priority'])
  sort?: 'updated' | 'due' | 'title' | 'priority';

  @IsOptional() @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number = 50;
}

export class ExperimentDocumentDto {
  @IsIn(['REPORT', 'DATA', 'PROTOCOL', 'REFERENCE', 'OTHER'])
  kind!: string;

  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}
