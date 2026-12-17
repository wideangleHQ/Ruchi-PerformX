import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsNumber,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** One KPI's share of the owner's weight, in percent to two places. */
export class KpiWeightEntryDto {
  @IsUUID()
  kpi_id!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  weight!: number;
}

/**
 * Body of `PUT /kpis/weights/:userId`. The whole distribution for the owner's
 * active KPIs in the period: all of them, totalling exactly 100. The owner and
 * the acting user come from the route and the token, never from here.
 */
export class SetKpiWeightsDto {
  @IsDateString()
  period_start!: string;

  @IsDateString()
  period_end!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => KpiWeightEntryDto)
  weights!: KpiWeightEntryDto[];
}
