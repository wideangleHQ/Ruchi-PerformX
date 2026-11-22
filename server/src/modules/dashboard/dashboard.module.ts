import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PollsModule } from '../polls/polls.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { DashboardAnalyticsService } from './dashboard-analytics.service';
import { KpiModule } from '../kpi/kpi.module';

@Module({
  imports: [PrismaModule, PollsModule, KpiModule],
  controllers: [DashboardController],
  providers: [DashboardService, DashboardAnalyticsService],
  exports: [DashboardAnalyticsService],
})
export class DashboardModule {}
