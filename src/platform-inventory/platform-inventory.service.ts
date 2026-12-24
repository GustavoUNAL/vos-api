import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, StockMoveType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  applyStockDelta,
  loadMovementStats,
} from '../common/stock-ledger';
import type { TenantContext } from '../tenant/tenant.types';
import { CreateInventoryItemDto } from './dto/create-inventory-item.dto';
import { UpdateInventoryItemDto } from './dto/update-inventory-item.dto';
import { InventoryQuantityNoteDto } from './dto/inventory-quantity-note.dto';
import { mapInventoryItem } from './platform-inventory.mapper';
import {
  addDaysKey,
  bogotaTodayKey,
  formatExpiryDate,
  parseExpiryDate,
} from '../common/inventory-expiry';

type ListOpts = {
  page: number;
  limit: number;
  search?: string;
  categoryId?: string;
  lot?: string;
  availability?: 'available' | 'depleted';
  belowMinimum?: boolean;
  includeStats?: boolean;
  activeOnly?: boolean;
  behavior?: 'CONSUMABLE' | 'CAPITAL_ASSET';
  expiry?: 'expired' | 'soon';
};

const itemInclude = {
  category: true,
  purchaseLot: true,
} as const;

@Injectable()
export class PlatformInventoryService {
  constructor(private readonly prisma: PrismaService) {}

  private buildWhere(
    tenant: TenantContext,
    opts: Omit<ListOpts, 'page' | 'limit'>,
  ): Prisma.InventoryItemWhereInput {
    const where: Prisma.InventoryItemWhereInput = {
      companyId: tenant.companyId,
    };

    if (opts.activeOnly !== false) {
      where.active = true;
    }

    if (opts.search?.trim()) {
      const q = opts.search.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { lotLabel: { contains: q, mode: 'insensitive' } },
      ];
    }

    if (opts.categoryId?.trim()) {
      where.categoryId = opts.categoryId.trim();
    }

    if (opts.lot?.trim()) {
      where.lotLabel = { contains: opts.lot.trim(), mode: 'insensitive' };
    }

    if (opts.availability === 'available') {
      where.quantity = { gt: 0 };
    } else if (opts.availability === 'depleted') {
      where.quantity = { lte: 0 };
    }

    if (opts.behavior === 'CONSUMABLE' || opts.behavior === 'CAPITAL_ASSET') {
      where.behavior = opts.behavior;
    }

    return where;
  }

  async findAll(tenant: TenantContext, opts: ListOpts) {
    const page = Math.max(1, opts.page);
    const limit = Math.min(Math.max(1, opts.limit), 1000);
    const skip = (page - 1) * limit;
    const where = this.buildWhere(tenant, opts);

    let rows = await this.prisma.inventoryItem.findMany({
      where,
      orderBy: { name: 'asc' },
      include: itemInclude,
    });

    if (opts.belowMinimum) {
      rows = rows.filter((row) => {
        if (row.minStock == null) return false;
        return Number(row.quantity) <= Number(row.minStock);
      });
    }

    if (opts.expiry === 'expired' || opts.expiry === 'soon') {
      const today = bogotaTodayKey();
      const soonLimit = addDaysKey(today, 7);
      rows = rows.filter((row) => {
        const day = formatExpiryDate(row.expiresAt);
        if (!day) return false;
        if (opts.expiry === 'expired') return day < today;
        return day >= today && day <= soonLimit;
      });
    }

    const total = rows.length;
    const pageRows = rows.slice(skip, skip + limit);
    const movements = opts.includeStats
      ? await loadMovementStats(
          this.prisma,
          tenant.companyId,
          pageRows.map((row) => row.id),
        )
      : null;

    return {
      data: pageRows.map((row) =>
        mapInventoryItem(row, {
          includeStats: opts.includeStats,
          movements: movements?.get(row.id),
        }),
      ),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
        hasNextPage: skip + pageRows.length < total,
      },
    };
  }

  async listCategories(tenant: TenantContext) {
    const rows = await this.prisma.productCategory.findMany({
      where: { companyId: tenant.companyId, active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, slug: true, parentId: true },
    });

    const inventorySlugs = new Set([
      'insumos',
      'comestibles',
      'bebidas',
      'insumos-para-cocteles',
      'inventory-licores',
      'inventory-varios',
    ]);

    const filtered = rows.filter(
      (r) =>
        r.name.startsWith('INVENTORY::') ||
        inventorySlugs.has(r.slug) ||
        r.slug.startsWith('inventory-') ||
        r.slug.includes('insumo'),
    );

    const list = filtered.length > 0 ? filtered : rows;

    return list.map((row) => ({
      id: row.id,
      name: row.name.startsWith('INVENTORY::')
        ? row.name.slice('INVENTORY::'.length)
        : row.name,
      type: 'INVENTORY',
      slug: row.slug,
      parentId: row.parentId,
    }));
  }

  async findOne(
    tenant: TenantContext,
    id: string,
    includeStats?: boolean,
  ) {
    const row = await this.prisma.inventoryItem.findFirst({
      where: { id, companyId: tenant.companyId },
      include: itemInclude,
    });
    if (!row) throw new NotFoundException('Ítem de inventario no encontrado');
    const movements = includeStats
      ? await loadMovementStats(this.prisma, tenant.companyId, [row.id])
      : null;
    return mapInventoryItem(row, {
      includeStats,
      movements: movements?.get(row.id),
    });
  }

  async create(tenant: TenantContext, dto: CreateInventoryItemDto) {
    if (dto.categoryId) {
      await this.ensureCategory(tenant, dto.categoryId);
    }

    let expiresAt: Date | null = null;
    try {
      expiresAt = parseExpiryDate(dto.expiresAt) ?? null;
    } catch {
      throw new BadRequestException('Fecha de vencimiento inválida.');
    }

    const row = await this.prisma.inventoryItem.create({
      data: {
        companyId: tenant.companyId,
        name: dto.name.trim(),
        categoryId: dto.categoryId?.trim() || null,
        unit: dto.unit.trim(),
        unitCost: new Prisma.Decimal(dto.unitCost),
        quantity: new Prisma.Decimal(dto.quantity),
        minStock:
          dto.minStock != null ? new Prisma.Decimal(dto.minStock) : null,
        lotLabel: dto.lot?.trim() || null,
        expiresAt,
        behavior: dto.behavior ?? 'CONSUMABLE',
        active: true,
      },
      include: itemInclude,
    });

    return mapInventoryItem(row, { includeStats: true });
  }

  async update(
    tenant: TenantContext,
    id: string,
    dto: UpdateInventoryItemDto,
  ) {
    const existing = await this.prisma.inventoryItem.findFirst({
      where: { id, companyId: tenant.companyId },
    });
    if (!existing) throw new NotFoundException('Ítem de inventario no encontrado');

    if (dto.categoryId) {
      await this.ensureCategory(tenant, dto.categoryId);
    }

    const data: Prisma.InventoryItemUpdateInput = {};

    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.categoryId !== undefined) {
      data.category = dto.categoryId
        ? { connect: { id: dto.categoryId } }
        : { disconnect: true };
    }
    if (dto.unit !== undefined) data.unit = dto.unit.trim();
    if (dto.unitCost !== undefined) {
      data.unitCost = new Prisma.Decimal(dto.unitCost);
    }
    const nextQuantity =
      dto.quantity !== undefined ? new Prisma.Decimal(dto.quantity) : null;
    const quantityDelta =
      nextQuantity != null ? nextQuantity.minus(existing.quantity) : null;
    if (dto.minStock !== undefined) {
      data.minStock =
        dto.minStock == null ? null : new Prisma.Decimal(dto.minStock);
    }
    if (dto.lot !== undefined) {
      data.lotLabel = dto.lot?.trim() || null;
    }
    if (dto.expiresAt !== undefined) {
      try {
        data.expiresAt = parseExpiryDate(dto.expiresAt) ?? null;
      } catch {
        throw new BadRequestException('Fecha de vencimiento inválida.');
      }
    }
    if (dto.behavior !== undefined) data.behavior = dto.behavior;
    if (dto.active !== undefined) data.active = dto.active;

    const row = await this.prisma.$transaction(async (tx) => {
      if (quantityDelta != null && !quantityDelta.isZero()) {
        await applyStockDelta(tx, {
          companyId: tenant.companyId,
          inventoryItemId: id,
          type: StockMoveType.ADJUSTMENT,
          delta: quantityDelta,
          userId: tenant.userId,
          note: 'Ajuste manual de cantidad',
        });
      }
      if (Object.keys(data).length === 0) {
        return tx.inventoryItem.findFirstOrThrow({
          where: { id },
          include: itemInclude,
        });
      }
      return tx.inventoryItem.update({
        where: { id },
        data,
        include: itemInclude,
      });
    });

    return this.withMovementStats(tenant, row);
  }

  async recordWaste(
    tenant: TenantContext,
    id: string,
    dto: InventoryQuantityNoteDto,
  ) {
    return this.recordDelta(tenant, id, dto, StockMoveType.WASTE, true);
  }

  async recordCount(
    tenant: TenantContext,
    id: string,
    dto: InventoryQuantityNoteDto,
  ) {
    const target = new Prisma.Decimal(dto.quantity);
    if (target.lt(0)) {
      throw new BadRequestException('El conteo no puede ser negativo.');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.inventoryItem.findFirst({
        where: { id, companyId: tenant.companyId },
      });
      if (!existing) throw new NotFoundException('Ítem de inventario no encontrado');
      const delta = target.minus(existing.quantity);
      if (!delta.isZero()) {
        await applyStockDelta(tx, {
          companyId: tenant.companyId,
          inventoryItemId: id,
          type: StockMoveType.COUNT,
          delta,
          userId: tenant.userId,
          note: dto.note?.trim() || 'Conteo físico',
        });
      }
      return tx.inventoryItem.findFirstOrThrow({
        where: { id },
        include: itemInclude,
      });
    });
    return this.withMovementStats(tenant, row);
  }

  private async recordDelta(
    tenant: TenantContext,
    id: string,
    dto: InventoryQuantityNoteDto,
    type: StockMoveType,
    outbound: boolean,
  ) {
    const qty = new Prisma.Decimal(dto.quantity);
    if (qty.lte(0)) {
      throw new BadRequestException('La cantidad tiene que ser mayor que cero.');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.inventoryItem.findFirst({
        where: { id, companyId: tenant.companyId },
      });
      if (!existing) throw new NotFoundException('Ítem de inventario no encontrado');
      const applied = await applyStockDelta(tx, {
        companyId: tenant.companyId,
        inventoryItemId: id,
        type,
        delta: outbound ? qty.negated() : qty,
        userId: tenant.userId,
        note: dto.note?.trim() || (type === StockMoveType.WASTE ? 'Merma' : null),
      });
      if (!applied) {
        throw new BadRequestException('No se pudo registrar el movimiento.');
      }
      return tx.inventoryItem.findFirstOrThrow({
        where: { id },
        include: itemInclude,
      });
    });
    return this.withMovementStats(tenant, row);
  }

  private async withMovementStats(
    tenant: TenantContext,
    row: Prisma.InventoryItemGetPayload<{ include: typeof itemInclude }>,
  ) {
    const movements = await loadMovementStats(this.prisma, tenant.companyId, [
      row.id,
    ]);
    return mapInventoryItem(row, {
      includeStats: true,
      movements: movements.get(row.id),
    });
  }

  async listDuplicates(tenant: TenantContext) {
    const items = await this.prisma.inventoryItem.findMany({
      where: { companyId: tenant.companyId, active: true },
      select: {
        id: true,
        name: true,
        unit: true,
        quantity: true,
        createdAt: true,
        recipeIngredients: { select: { id: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const groups = new Map<
      string,
      {
        name: string;
        unit: string;
        items: Array<{
          id: string;
          quantity: number;
          recipeUses: number;
        }>;
      }
    >();
    for (const item of items) {
      const key = `${item.name.trim().toLowerCase()}::${item.unit.trim().toLowerCase()}`;
      const group = groups.get(key) ?? {
        name: item.name.trim(),
        unit: item.unit.trim() || 'und',
        items: [],
      };
      group.items.push({
        id: item.id,
        quantity: Number(item.quantity),
        recipeUses: item.recipeIngredients.length,
      });
      groups.set(key, group);
    }
    const duplicates = [...groups.values()]
      .filter((g) => g.items.length > 1)
      .map((g) => ({
        name: g.name,
        unit: g.unit,
        count: g.items.length,
        totalQuantity: g.items.reduce((sum, row) => sum + row.quantity, 0),
      }))
      .sort((a, b) => b.count - a.count);
    return {
      groupCount: duplicates.length,
      extraItems: duplicates.reduce((sum, g) => sum + g.count - 1, 0),
      duplicates,
    };
  }

  async mergeDuplicates(tenant: TenantContext) {
    const items = await this.prisma.inventoryItem.findMany({
      where: { companyId: tenant.companyId, active: true },
      include: { recipeIngredients: { select: { id: true, recipeId: true, quantity: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const groups = new Map<string, typeof items>();
    for (const item of items) {
      const key = `${item.name.trim().toLowerCase()}::${item.unit.trim().toLowerCase()}`;
      const list = groups.get(key) ?? [];
      list.push(item);
      groups.set(key, list);
    }

    let mergedGroups = 0;
    let archivedItems = 0;

    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const canonical = [...group].sort((a, b) => {
        const recipeDiff = b.recipeIngredients.length - a.recipeIngredients.length;
        if (recipeDiff !== 0) return recipeDiff;
        return a.createdAt.getTime() - b.createdAt.getTime();
      })[0];
      const extras = group.filter((item) => item.id !== canonical.id);
      await this.prisma.$transaction(async (tx) => {
        let quantity = canonical.quantity;
        for (const extra of extras) {
          quantity = quantity.add(extra.quantity);
          for (const ing of extra.recipeIngredients) {
            const already = await tx.recipeIngredient.findFirst({
              where: { recipeId: ing.recipeId, inventoryItemId: canonical.id },
            });
            if (already) {
              await tx.recipeIngredient.update({
                where: { id: already.id },
                data: { quantity: already.quantity.add(ing.quantity) },
              });
              await tx.recipeIngredient.delete({ where: { id: ing.id } });
            } else {
              await tx.recipeIngredient.update({
                where: { id: ing.id },
                data: { inventoryItemId: canonical.id },
              });
            }
          }
          await tx.stockMove.updateMany({
            where: { inventoryItemId: extra.id },
            data: { inventoryItemId: canonical.id },
          });
          await tx.purchaseLotLine.updateMany({
            where: { inventoryItemId: extra.id },
            data: { inventoryItemId: canonical.id },
          });
          await tx.inventoryItem.update({
            where: { id: extra.id },
            data: { active: false, quantity: new Prisma.Decimal(0) },
          });
        }
        await tx.inventoryItem.update({
          where: { id: canonical.id },
          data: { quantity },
        });
      });
      mergedGroups += 1;
      archivedItems += extras.length;
    }

    return { ok: true, mergedGroups, archivedItems };
  }

  async remove(tenant: TenantContext, id: string) {
    const existing = await this.prisma.inventoryItem.findFirst({
      where: { id, companyId: tenant.companyId },
      include: {
        recipeIngredients: { select: { id: true } },
        purchaseLotLines: { select: { id: true } },
      },
    });
    if (!existing) throw new NotFoundException('Ítem de inventario no encontrado');

    if (existing.recipeIngredients.length > 0) {
      await this.prisma.inventoryItem.update({
        where: { id },
        data: { active: false },
      });
      return { ok: true, archived: true };
    }

    if (existing.purchaseLotLines.length > 0) {
      throw new BadRequestException(
        'No se puede eliminar: el ítem está ligado a una compra. Desactívalo en su lugar.',
      );
    }

    await this.prisma.inventoryItem.delete({ where: { id } });
    return { ok: true, archived: false };
  }

  private async ensureCategory(tenant: TenantContext, categoryId: string) {
    const cat = await this.prisma.productCategory.findFirst({
      where: { id: categoryId, companyId: tenant.companyId },
    });
    if (!cat) throw new BadRequestException('Categoría no encontrada');
  }
}
