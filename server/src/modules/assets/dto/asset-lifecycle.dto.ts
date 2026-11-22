import { Type } from 'class-transformer';
import {
  IsDateString, IsDecimal, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min,
} from 'class-validator';

import { CONDITIONS, LIFECYCLE_TYPES, REQUEST_KINDS, SETTABLE_AVAILABILITIES } from '../asset-lifecycle-rules';

export class RegisterLifecycleDto {
  @IsNotEmpty() @IsString() @MaxLength(60)
  assetTag!: string;

  @IsNotEmpty() @IsString() @MaxLength(60)
  category!: string;

  @IsOptional() @IsString() @MaxLength(255)
  makeModel?: string;

  @IsOptional() @IsString() @MaxLength(120)
  serialNumber?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  specifications?: string;

  @IsOptional() @IsDateString()
  purchaseDate?: string;

  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  purchaseCost?: string;

  @IsOptional() @IsString() @MaxLength(255)
  supplier?: string;

  @IsOptional() @IsDateString()
  warrantyUntil?: string;

  @IsOptional() @IsDateString()
  nextServiceDue?: string;

  @IsOptional() @IsIn(CONDITIONS as unknown as string[])
  condition?: string;

  @IsOptional() @IsIn(SETTABLE_AVAILABILITIES as unknown as string[])
  availability?: string;

  @IsOptional() @IsUUID()
  departmentId?: string;
}

/** The tag and the department are not here: the tag is the asset's identity, and a department move needs approval. */
export class UpdateLifecycleDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(60)
  category?: string;

  @IsOptional() @IsString() @MaxLength(255)
  makeModel?: string;

  @IsOptional() @IsString() @MaxLength(120)
  serialNumber?: string;

  @IsOptional() @IsString() @MaxLength(4000)
  specifications?: string;

  @IsOptional() @IsDateString()
  purchaseDate?: string;

  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  purchaseCost?: string;

  @IsOptional() @IsString() @MaxLength(255)
  supplier?: string;

  @IsOptional() @IsDateString()
  warrantyUntil?: string;

  @IsOptional() @IsDateString()
  nextServiceDue?: string;

  @IsOptional() @IsIn(CONDITIONS as unknown as string[])
  condition?: string;

  @IsOptional() @IsIn(SETTABLE_AVAILABILITIES as unknown as string[])
  availability?: string;

  @IsOptional() @IsString() @MaxLength(1000)
  note?: string;
}

export class StartMaintenanceDto {
  @IsNotEmpty() @IsString() @MaxLength(1000)
  note!: string;
}

export class FinishMaintenanceDto {
  @IsOptional() @IsString() @MaxLength(1000)
  note?: string;

  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  cost?: string;

  @IsOptional() @IsDateString()
  nextServiceDue?: string;

  @IsOptional() @IsIn(CONDITIONS as unknown as string[])
  condition?: string;
}

export class AssetRequestDto {
  @IsIn(REQUEST_KINDS as unknown as string[])
  kind!: string;

  @IsNotEmpty() @IsString() @MaxLength(2000)
  reason!: string;

  /** For a department transfer. */
  @IsOptional() @IsUUID()
  toDepartmentId?: string;

  /** For a disposal: sold, scrapped, recycled, donated. */
  @IsOptional() @IsString() @MaxLength(60)
  disposalMethod?: string;
}

export class DecideAssetRequestDto {
  @IsIn(['APPROVE', 'REJECT'])
  decision!: 'APPROVE' | 'REJECT';

  @IsOptional() @IsString() @MaxLength(2000)
  comment?: string;
}

export class AssetDocumentDto {
  @IsIn(['INVOICE', 'WARRANTY', 'MANUAL', 'SERVICE_RECORD', 'DISPOSAL', 'OTHER'])
  kind!: string;

  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}

export class LifecycleListQuery {
  @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @IsOptional() @IsString()
  availability?: string;

  @IsOptional() @IsString()
  condition?: string;

  @IsOptional() @IsUUID()
  departmentId?: string;

  @IsOptional() @IsIn(['created_at', 'asset_tag', 'warranty_until', 'next_service_due', 'purchase_cost'])
  sort?: string;

  @IsOptional() @IsIn(['asc', 'desc'])
  dir?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  pageSize?: number;
}
