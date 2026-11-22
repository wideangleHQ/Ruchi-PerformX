import {
  IsDateString, IsDecimal, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength,
} from 'class-validator';

import { RESOURCE_KINDS, RISK_KINDS, RISK_STATUSES, SEVERITIES } from '../project-planning-rules';

export class BudgetLineDto {
  @IsNotEmpty() @IsString() @MaxLength(60)
  category!: string;

  @IsNotEmpty() @IsString() @MaxLength(255)
  description!: string;

  @IsDecimal({ decimal_digits: '0,2' })
  plannedAmount!: string;
}

export class UpdateBudgetLineDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(60)
  category?: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(255)
  description?: string;

  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  plannedAmount?: string;

  /** The oversight team releases money; the lead only asks for it. */
  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  allocatedAmount?: string;

  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  spentAmount?: string;
}

export class ResourceDto {
  @IsIn(RESOURCE_KINDS as unknown as string[])
  kind!: string;

  @IsNotEmpty() @IsString() @MaxLength(255)
  name!: string;

  /** For a person: who. Their real record, not a typed name. */
  @IsOptional() @IsUUID()
  userId?: string;

  @IsOptional() @IsString() @MaxLength(20)
  unit?: string;

  @IsDecimal({ decimal_digits: '0,2' })
  plannedQty!: string;

  @IsOptional() @IsDateString()
  neededFrom?: string;

  @IsOptional() @IsDateString()
  neededTo?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;
}

export class UpdateResourceDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(255)
  name?: string;

  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  plannedQty?: string;

  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  allocatedQty?: string;

  @IsOptional() @IsDateString()
  neededFrom?: string;

  @IsOptional() @IsDateString()
  neededTo?: string;

  @IsOptional() @IsString() @MaxLength(2000)
  notes?: string;
}

export class RiskDto {
  @IsIn(RISK_KINDS as unknown as string[])
  kind!: string;

  @IsNotEmpty() @IsString() @MaxLength(255)
  title!: string;

  @IsOptional() @IsString() @MaxLength(4000)
  description?: string;

  @IsOptional() @IsIn(SEVERITIES as unknown as string[])
  severity?: string;

  @IsOptional() @IsUUID()
  ownerId?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  mitigation?: string;

  @IsOptional() @IsDateString()
  dueDate?: string;

  /** For a dependency: the project it waits on. */
  @IsOptional() @IsUUID()
  dependsOnProjectId?: string;
}

export class UpdateRiskDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(255)
  title?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  description?: string;

  @IsOptional() @IsIn(SEVERITIES as unknown as string[])
  severity?: string;

  @IsOptional() @IsIn(RISK_STATUSES as unknown as string[])
  status?: string;

  @IsOptional() @IsUUID()
  ownerId?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  mitigation?: string;

  @IsOptional() @IsDateString()
  dueDate?: string;
}

export class ProjectDocumentDto {
  @IsIn(['PLAN', 'CONTRACT', 'REPORT', 'REFERENCE', 'OTHER'])
  kind!: string;

  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}
