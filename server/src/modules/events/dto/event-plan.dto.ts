import { IsDecimal, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

/** Body of `PATCH /events/:id/plan`. Nothing here moves money; that is the lines. */
export class UpdateEventPlanDto {
  @IsOptional() @IsString() @MaxLength(4000)
  objectives?: string;

  @IsOptional() @IsUUID()
  departmentId?: string;

  @IsOptional() @IsUUID()
  ownerId?: string;
}

/** Amounts are strings, as everywhere money moves, so no float is ever involved. */
export class EventBudgetLineDto {
  @IsNotEmpty() @IsString() @MaxLength(60)
  category!: string;

  @IsNotEmpty() @IsString() @MaxLength(255)
  description!: string;

  @IsDecimal({ decimal_digits: '0,2' })
  amount!: string;

  @IsOptional() @IsUUID()
  vendorId?: string;

  @IsOptional() @IsString() @MaxLength(255)
  vendorName?: string;
}

export class UpdateEventBudgetLineDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(60)
  category?: string;

  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(255)
  description?: string;

  @IsOptional() @IsDecimal({ decimal_digits: '0,2' })
  amount?: string;

  @IsOptional() @IsUUID()
  vendorId?: string;

  @IsOptional() @IsString() @MaxLength(255)
  vendorName?: string;
}

export class SubmitEventPlanDto {
  /** Required when the plan was already approved: why the budget has to change. */
  @IsOptional() @IsString() @MaxLength(2000)
  comment?: string;
}

export class DecideEventPlanDto {
  @IsIn(['APPROVE', 'REJECT', 'RETURN'])
  action!: 'APPROVE' | 'REJECT' | 'RETURN';

  /** Required for a rejection or a return, so the owner knows what to fix. */
  @IsOptional() @IsString() @MaxLength(2000)
  comment?: string;
}

export class EventDocumentDto {
  @IsIn(['BILL', 'QUOTATION', 'PROPOSAL', 'OTHER'])
  kind!: string;

  @IsOptional() @IsString() @MaxLength(500)
  note?: string;
}
