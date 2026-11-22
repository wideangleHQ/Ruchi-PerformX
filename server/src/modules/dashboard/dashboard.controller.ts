import { Controller, Get, Query } from '@nestjs/common';
import { role_enum } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtPayload } from '../../common/types/jwt-payload.type';
import { DashboardService } from './dashboard.service';
import { DashboardAnalyticsService } from './dashboard-analytics.service';
import { DashboardAnalyticsQueryDto } from './dto/dashboard-analytics-query.dto';

@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly analyticsService: DashboardAnalyticsService,
  ) {}

  @Get()
  getDashboard(@CurrentUser() user: JwtPayload) {
    return this.dashboardService.getDashboard(user);
  }

  /** Management analytics for the home dashboard. MD, EA, PA and HOD only; scope is applied in the service. */
  @Get('analytics')
  @Roles(role_enum.MD, role_enum.EA, role_enum.PA, role_enum.HOD)
  analytics(@Query() query: DashboardAnalyticsQueryDto, @CurrentUser() user: JwtPayload) {
    return this.analyticsService.analytics(query, user);
  }
}
