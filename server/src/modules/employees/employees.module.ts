import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { CommonModule } from '../../common/common.module';
import { ScoringModule } from '../scoring/scoring.module';
import { KpiModule } from '../kpi/kpi.module';
import { EmployeesController } from './employees.controller';
import { EmployeesService } from './employees.service';

@Module({
  imports: [AuthModule, CommonModule, ScoringModule, KpiModule],
  controllers: [EmployeesController],
  providers: [EmployeesService],
})
export class EmployeesModule {}
