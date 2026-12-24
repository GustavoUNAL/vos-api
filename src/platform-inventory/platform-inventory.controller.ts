import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseIntPipe,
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
import { CreateInventoryItemDto } from './dto/create-inventory-item.dto';
import { UpdateInventoryItemDto } from './dto/update-inventory-item.dto';
import { InventoryQuantityNoteDto } from './dto/inventory-quantity-note.dto';
import { PlatformInventoryService } from './platform-inventory.service';

@UseGuards(JwtAuthGuard, TenantGuard, PermissionsGuard)
@Controller('inventory')
export class PlatformInventoryController {
  constructor(
    private readonly platformInventoryService: PlatformInventoryService,
  ) {}

  @Get('categories')
  @RequirePermissions('inventory.view')
  listCategories(@CurrentTenant() tenant: TenantContext) {
    return this.platformInventoryService.listCategories(tenant);
  }

  @Get('duplicates')
  @RequirePermissions('inventory.view')
  listDuplicates(@CurrentTenant() tenant: TenantContext) {
    return this.platformInventoryService.listDuplicates(tenant);
  }

  @Post('duplicates/merge')
  @RequirePermissions('inventory.update')
  mergeDuplicates(@CurrentTenant() tenant: TenantContext) {
    return this.platformInventoryService.mergeDuplicates(tenant);
  }

  @Get()
  @RequirePermissions('inventory.view')
  findAll(
    @CurrentTenant() tenant: TenantContext,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('search') search?: string,
    @Query('categoryId') categoryId?: string,
    @Query('lot') lot?: string,
    @Query('availability') availability?: 'available' | 'depleted',
    @Query('behavior') behaviorRaw?: string,
    @Query('belowMinimum') belowMinimumRaw?: string,
    @Query('includeStats') includeStatsRaw?: string,
    @Query('expiry') expiryRaw?: string,
    @Query('view') viewRaw?: string,
  ) {
    const belowMinimum = ['1', 'true', 'yes'].includes(
      belowMinimumRaw?.trim().toLowerCase() ?? '',
    );
    const includeStats = ['1', 'true', 'yes'].includes(
      includeStatsRaw?.trim().toLowerCase() ?? '',
    );

    return this.platformInventoryService.findAll(tenant, {
      page,
      limit,
      search,
      categoryId,
      lot,
      availability:
        availability === 'available' || availability === 'depleted'
          ? availability
          : undefined,
      behavior:
        behaviorRaw === 'CONSUMABLE' || behaviorRaw === 'CAPITAL_ASSET'
          ? behaviorRaw
          : undefined,
      belowMinimum,
      includeStats,
      expiry:
        expiryRaw === 'expired' || expiryRaw === 'soon' ? expiryRaw : undefined,
      view: viewRaw === 'stock' ? 'stock' : undefined,
    });
  }

  @Get(':id/report')
  @RequirePermissions('inventory.view')
  findReport(
    @CurrentTenant() tenant: TenantContext,
    @Param('id') id: string,
    @Query('days') daysRaw?: string,
  ) {
    const days = daysRaw != null && daysRaw.trim() !== '' ? Number(daysRaw) : 14;
    return this.platformInventoryService.findReport(tenant, id, days);
  }

  @Get(':id')
  @RequirePermissions('inventory.view')
  findOne(
    @CurrentTenant() tenant: TenantContext,
    @Param('id') id: string,
    @Query('includeStats') includeStatsRaw?: string,
  ) {
    const includeStats = ['1', 'true', 'yes'].includes(
      includeStatsRaw?.trim().toLowerCase() ?? '',
    );
    return this.platformInventoryService.findOne(tenant, id, includeStats);
  }

  @Post()
  @RequirePermissions('inventory.create')
  create(
    @CurrentTenant() tenant: TenantContext,
    @Body() dto: CreateInventoryItemDto,
  ) {
    return this.platformInventoryService.create(tenant, dto);
  }

  @Post(':id/waste')
  @RequirePermissions('inventory.update')
  recordWaste(
    @CurrentTenant() tenant: TenantContext,
    @Param('id') id: string,
    @Body() dto: InventoryQuantityNoteDto,
  ) {
    return this.platformInventoryService.recordWaste(tenant, id, dto);
  }

  @Post(':id/count')
  @RequirePermissions('inventory.update')
  recordCount(
    @CurrentTenant() tenant: TenantContext,
    @Param('id') id: string,
    @Body() dto: InventoryQuantityNoteDto,
  ) {
    return this.platformInventoryService.recordCount(tenant, id, dto);
  }

  @Patch(':id')
  @RequirePermissions('inventory.update')
  update(
    @CurrentTenant() tenant: TenantContext,
    @Param('id') id: string,
    @Body() dto: UpdateInventoryItemDto,
  ) {
    return this.platformInventoryService.update(tenant, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('inventory.delete')
  remove(@CurrentTenant() tenant: TenantContext, @Param('id') id: string) {
    return this.platformInventoryService.remove(tenant, id);
  }
}
