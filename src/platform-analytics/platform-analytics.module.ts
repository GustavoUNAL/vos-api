import { Module } from '@nestjs/common';
import { BreakEvenService } from './break-even.service';
import { PlatformAnalyticsController } from './platform-analytics.controller';
import { PlatformAnalyticsService } from './platform-analytics.service';
import { StockCapacityService } from './stock-capacity.service';

@Module({
  controllers: [PlatformAnalyticsController],
  providers: [PlatformAnalyticsService, BreakEvenService, StockCapacityService],
})
export class PlatformAnalyticsModule {}
