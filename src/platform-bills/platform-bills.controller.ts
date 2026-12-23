import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../tenant/tenant.guard';
import { PermissionsGuard } from '../tenant/permissions.guard';
import { RequirePermissions } from '../tenant/permissions.decorator';
import { CurrentTenant } from '../tenant/tenant.decorator';
import type { TenantContext } from '../tenant/tenant.types';
import { CreateBillDto, UpdateBillDto } from './dto/bill.dto';
import { PlatformBillsService } from './platform-bills.service';

@UseGuards(JwtAuthGuard, TenantGuard, PermissionsGuard)
@Controller('bills')
export class PlatformBillsController {
  constructor(private readonly billsService: PlatformBillsService) {}

  @Get()
  @RequirePermissions('finance.view')
  list(
    @CurrentTenant() tenant: TenantContext,
    @Query('expenseMonth') expenseMonth?: string,
    @Query('status') status?: string,
  ) {
    return this.billsService.list(tenant, { expenseMonth, status });
  }

  @Post()
  @RequirePermissions('finance.view')
  create(@CurrentTenant() tenant: TenantContext, @Body() dto: CreateBillDto) {
    return this.billsService.create(tenant, dto);
  }

  @Patch(':id')
  @RequirePermissions('finance.view')
  update(
    @CurrentTenant() tenant: TenantContext,
    @Param('id') id: string,
    @Body() dto: UpdateBillDto,
  ) {
    return this.billsService.update(tenant, id, dto);
  }

  @Post(':id/pay')
  @RequirePermissions('finance.view')
  pay(
    @CurrentTenant() tenant: TenantContext,
    @Param('id') id: string,
    @Body() body: { paymentMethod?: string },
  ) {
    return this.billsService.markPaid(tenant, id, body?.paymentMethod);
  }

  @Delete(':id')
  @RequirePermissions('finance.view')
  remove(@CurrentTenant() tenant: TenantContext, @Param('id') id: string) {
    return this.billsService.remove(tenant, id);
  }
}
