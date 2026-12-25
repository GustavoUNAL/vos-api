import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../tenant/tenant.guard';
import { PermissionsGuard } from '../tenant/permissions.guard';
import { RequirePermissions } from '../tenant/permissions.decorator';
import { CurrentTenant } from '../tenant/tenant.decorator';
import type { TenantContext } from '../tenant/tenant.types';
import type { AnalyticsGranularity } from './analytics-period';
import { canAccessFinancialPlan } from './break-even.math';
import { BreakEvenService } from './break-even.service';
import { PlatformAnalyticsService } from './platform-analytics.service';
import { StockCapacityService } from './stock-capacity.service';

@UseGuards(JwtAuthGuard, TenantGuard, PermissionsGuard)
@Controller('analytics')
export class PlatformAnalyticsController {
  constructor(
    private readonly analyticsService: PlatformAnalyticsService,
    private readonly breakEvenService: BreakEvenService,
    private readonly stockCapacityService: StockCapacityService,
  ) {}

  @Get('stock-capacity')
  @RequirePermissions('finance.view')
  stockCapacity(@CurrentTenant() tenant: TenantContext) {
    if (!canAccessFinancialPlan(tenant.role)) {
      throw new ForbiddenException(
        'El plan financiero es solo para dueños y administración',
      );
    }
    return this.stockCapacityService.getHotDogCapacity(tenant);
  }

  @Get('break-even')
  @RequirePermissions('finance.view')
  breakEven(@CurrentTenant() tenant: TenantContext) {
    if (!canAccessFinancialPlan(tenant.role)) {
      throw new ForbiddenException(
        'El plan financiero es solo para dueños y administración',
      );
    }
    return this.breakEvenService.getPlan(tenant);
  }

  @Get('financial')
  @RequirePermissions('finance.view')
  financial(
    @CurrentTenant() tenant: TenantContext,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('granularity') granularity?: AnalyticsGranularity,
  ) {
    return this.analyticsService.getFinancialOverview(tenant, {
      dateFrom,
      dateTo,
      granularity,
    });
  }
}
