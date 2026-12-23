import { Module } from '@nestjs/common';
import { PlatformBillsController } from './platform-bills.controller';
import { PlatformBillsService } from './platform-bills.service';

@Module({
  controllers: [PlatformBillsController],
  providers: [PlatformBillsService],
  exports: [PlatformBillsService],
})
export class PlatformBillsModule {}
