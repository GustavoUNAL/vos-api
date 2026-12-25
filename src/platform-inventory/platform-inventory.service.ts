import {
  BadRequestException,
  ConflictException,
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
import {
  defaultShelfLifeDays,
  expiryDateFromShelfLife,
  expirySoonDays,
} from '../common/inventory-shelf-life';
import {
  inventorySearchHaystack,
  matchesSearch,
  normalizeSearch,
} from '../common/inventory-search';
import {
  deriveBottleCount,
  liquorFamilyForName,
  reconcileLiquorFamilies,
  roundBottleQty,
  syncLiquorFamilyFromBottles,
} from '../common/liquor-stock';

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
  view?: 'stock';
};

const itemInclude = {
  category: true,
  purchaseLot: true,
} as const;

type InventoryListRow = Prisma.InventoryItemGetPayload<{
  include: typeof itemInclude;
}>;

type StockListRow = InventoryListRow & {
  displayName?: string;
  bottleCount?: number;
  groupedBottleMl?: number | null;
};

function clampReportDays(daysRaw?: number): number {
  if (daysRaw == null || !Number.isFinite(daysRaw)) return 14;
  return Math.min(30, Math.max(7, Math.round(daysRaw)));
}

function roundQty(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function bogotaDayKey(value: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
  }).format(value);
}

function expiryStatus(
  day: string | null,
  shelfLifeDays?: number | null,
): 'expired' | 'soon' | 'ok' | null {
  if (!day) return null;
  const today = bogotaTodayKey();
  if (day < today) return 'expired';
  if (day <= addDaysKey(today, expirySoonDays(shelfLifeDays))) return 'soon';
  return 'ok';
}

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

  private searchHaystack(row: InventoryListRow): string {
    const family = liquorFamilyForName(row.name);
    return inventorySearchHaystack([
      row.name,
      family?.displayName,
      family?.members.join(' '),
      row.unit,
      row.lotLabel,
      row.category?.name,
      row.bottleMl ?? family?.bottleMl,
      family || row.bottleMl ? 'botella ml licor' : '',
    ]);
  }

  private groupStockRows(rows: InventoryListRow[]): StockListRow[] {
    const usedFamilies = new Set<string>();
    const grouped: StockListRow[] = [];

    for (const row of rows) {
      const family = liquorFamilyForName(row.name);
      if (!family) {
        grouped.push(row);
        continue;
      }
      if (usedFamilies.has(family.key)) continue;
      usedFamilies.add(family.key);
      const members = rows.filter(
        (item) => liquorFamilyForName(item.name)?.key === family.key,
      );
      const canonical =
        family.canonical
          .map((name) =>
            members.find(
              (item) => normalizeSearch(item.name) === normalizeSearch(name),
            ),
          )
          .find(Boolean) ?? members[0];
      const bottleMl = canonical.bottleMl ?? family.bottleMl;
      const bottleCount = roundBottleQty(
        deriveBottleCount(
          members.map((item) => ({
            quantity: Number(item.quantity),
            unit: item.unit,
          })),
          bottleMl,
        ),
      );
      grouped.push({
        ...canonical,
        displayName: family.displayName,
        bottleCount,
        groupedBottleMl: bottleMl,
      });
    }

    return grouped.sort((a, b) =>
      (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name, 'es'),
    );
  }

  async findAll(tenant: TenantContext, opts: ListOpts) {
    const page = Math.max(1, opts.page);
    const limit = Math.min(Math.max(1, opts.limit), 1000);
    const skip = (page - 1) * limit;
    const where = this.buildWhere(tenant, {
      ...opts,
      availability: opts.view === 'stock' ? undefined : opts.availability,
    });

    let rows = await this.prisma.inventoryItem.findMany({
      where,
      orderBy: { name: 'asc' },
      include: itemInclude,
    });

    if (opts.view !== 'stock' && opts.search?.trim()) {
      rows = rows.filter((row) =>
        matchesSearch(this.searchHaystack(row), opts.search ?? ''),
      );
    }

    if (opts.belowMinimum) {
      rows = rows.filter((row) => {
        if (row.minStock == null) return false;
        return Number(row.quantity) <= Number(row.minStock);
      });
    }

    if (opts.expiry === 'expired' || opts.expiry === 'soon') {
      rows = rows.filter((row) => {
        const status = expiryStatus(
          formatExpiryDate(row.expiresAt),
          row.shelfLifeDays,
        );
        return status === opts.expiry;
      });
    }

    const prepared: StockListRow[] =
      opts.view === 'stock'
        ? this.groupStockRows(rows)
            .filter((row) =>
              opts.search?.trim()
                ? matchesSearch(
                    inventorySearchHaystack([
                      this.searchHaystack(row),
                      row.displayName,
                    ]),
                    opts.search ?? '',
                  )
                : true,
            )
            .filter((row) => {
              const qty =
                row.bottleCount != null ? row.bottleCount : Number(row.quantity);
              if (opts.availability === 'available') return qty > 0;
              if (opts.availability === 'depleted') return qty <= 0;
              return true;
            })
        : rows;

    const total = prepared.length;
    const pageRows = prepared.slice(skip, skip + limit);
    const movements = opts.includeStats
      ? await loadMovementStats(
          this.prisma,
          tenant.companyId,
          pageRows.map((row) => row.id),
        )
      : null;

    return {
      data: pageRows.map((row) => {
        const mapped = mapInventoryItem(row, {
          includeStats: opts.includeStats,
          movements: movements?.get(row.id),
        });
        if (opts.view !== 'stock' || row.bottleCount == null) return mapped;
        return {
          ...mapped,
          name: row.displayName ?? mapped.name,
          quantity: String(roundBottleQty(row.bottleCount)),
          unit: 'botella',
          bottleMl: row.groupedBottleMl ?? mapped.bottleMl,
          bottleCount: row.bottleCount,
        };
      }),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
        hasNextPage: skip + pageRows.length < total,
      },
    };
  }

  private async assertUniqueItem(
    tenant: TenantContext,
    name: string,
    unit: string,
    excludeId?: string,
  ) {
    const wantedName = normalizeSearch(name);
    const wantedUnit = normalizeSearch(unit);
    const existing = await this.prisma.inventoryItem.findMany({
      where: {
        companyId: tenant.companyId,
        active: true,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true, name: true, unit: true },
    });
    const clash = existing.find(
      (item) =>
        normalizeSearch(item.name) === wantedName &&
        normalizeSearch(item.unit) === wantedUnit,
    );
    if (clash) {
      throw new ConflictException(
        `Ya existe ${clash.name} en ${clash.unit}. Use ese ítem en lugar de crear otro.`,
      );
    }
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

  async findReport(tenant: TenantContext, id: string, daysRaw?: number) {
    const days = clampReportDays(daysRaw);
    const row = await this.prisma.inventoryItem.findFirst({
      where: { id, companyId: tenant.companyId },
      include: itemInclude,
    });
    if (!row) throw new NotFoundException('Ítem de inventario no encontrado');

    const today = bogotaTodayKey();
    const fromDay = addDaysKey(today, -(days - 1));
    const fromInstant = new Date(`${fromDay}T00:00:00-05:00`);

    const [movementsMap, windowMoves, recentMoves, recipeRows] =
      await Promise.all([
        loadMovementStats(this.prisma, tenant.companyId, [row.id]),
        this.prisma.stockMove.findMany({
          where: {
            companyId: tenant.companyId,
            inventoryItemId: row.id,
            createdAt: { gte: fromInstant },
          },
          orderBy: { createdAt: 'asc' },
          select: {
            type: true,
            quantity: true,
            createdAt: true,
          },
        }),
        this.prisma.stockMove.findMany({
          where: { companyId: tenant.companyId, inventoryItemId: row.id },
          orderBy: { createdAt: 'desc' },
          take: 12,
          select: {
            id: true,
            type: true,
            quantity: true,
            qtyBefore: true,
            unit: true,
            note: true,
            createdAt: true,
          },
        }),
        this.prisma.recipeIngredient.findMany({
          where: {
            inventoryItemId: row.id,
            recipe: { companyId: tenant.companyId },
          },
          include: {
            recipe: {
              select: {
                product: { select: { id: true, name: true, status: true } },
              },
            },
          },
          orderBy: { sortOrder: 'asc' },
        }),
      ]);

    const qty = Number(row.quantity);
    const min = row.minStock != null ? Number(row.minStock) : null;
    const unitCost = Number(row.unitCost);
    const windowDelta = windowMoves.reduce(
      (sum, move) => sum + Number(move.quantity),
      0,
    );
    let runningQty = qty - windowDelta;
    const byDay = new Map<
      string,
      { inQty: number; outQty: number; moves: number }
    >();
    let periodIn = 0;
    let periodOut = 0;
    let periodWaste = 0;
    let periodSales = 0;
    let periodPurchase = 0;

    for (const move of windowMoves) {
      const day = bogotaDayKey(move.createdAt);
      const bucket = byDay.get(day) ?? { inQty: 0, outQty: 0, moves: 0 };
      const delta = Number(move.quantity);
      if (delta >= 0) {
        bucket.inQty += delta;
        periodIn += delta;
      } else {
        bucket.outQty += Math.abs(delta);
        periodOut += Math.abs(delta);
      }
      bucket.moves += 1;
      byDay.set(day, bucket);
      if (move.type === StockMoveType.WASTE) periodWaste += Math.abs(delta);
      if (move.type === StockMoveType.SALE) periodSales += Math.abs(delta);
      if (move.type === StockMoveType.PURCHASE) periodPurchase += delta;
    }

    const trend: {
      day: string;
      quantity: number;
      inQty: number;
      outQty: number;
    }[] = [];
    for (let i = 0; i < days; i++) {
      const day = addDaysKey(fromDay, i);
      const bucket = byDay.get(day);
      if (bucket) runningQty += bucket.inQty - bucket.outQty;
      trend.push({
        day,
        quantity: roundQty(runningQty),
        inQty: roundQty(bucket?.inQty ?? 0),
        outQty: roundQty(bucket?.outQty ?? 0),
      });
    }

    const dailyUse = periodOut / days;
    const daysCover =
      dailyUse > 0 && qty > 0 ? roundQty(qty / dailyUse) : null;
    const expiry = formatExpiryDate(row.expiresAt);

    return {
      item: mapInventoryItem(row, {
        includeStats: true,
        movements: movementsMap.get(row.id),
      }),
      snapshot: {
        quantity: roundQty(qty),
        unit: row.unit,
        unitCost: roundMoney(unitCost),
        stockValue: roundMoney(qty * unitCost),
        minStock: min,
        belowMinimum: min != null && qty <= min,
        depleted: qty <= 0,
        expiresAt: expiry,
        expiryStatus: expiryStatus(expiry, row.shelfLifeDays),
        shelfLifeDays: row.shelfLifeDays ?? null,
        daysCover,
        dailyUse: roundQty(dailyUse),
        bottleMl: row.bottleMl ?? liquorFamilyForName(row.name)?.bottleMl ?? null,
        bottleCount: (() => {
          const count = mapInventoryItem(row).bottleCount;
          return count == null ? null : roundBottleQty(count);
        })(),
      },
      period: {
        days,
        from: fromDay,
        to: today,
        received: roundQty(periodPurchase),
        consumedViaSales: roundQty(periodSales),
        waste: roundQty(periodWaste),
        inQty: roundQty(periodIn),
        outQty: roundQty(periodOut),
      },
      trend,
      recentMoves: recentMoves.map((move) => {
        const delta = Number(move.quantity);
        const before =
          move.qtyBefore != null ? Number(move.qtyBefore) : null;
        return {
          id: move.id,
          type: move.type,
          quantity: roundQty(delta),
          qtyBefore: before != null ? roundQty(before) : null,
          qtyAfter:
            before != null ? roundQty(before + delta) : null,
          unit: move.unit,
          note: move.note,
          createdAt: move.createdAt.toISOString(),
        };
      }),
      recipes: recipeRows.map((ing) => ({
        productId: ing.recipe.product.id,
        productName: ing.recipe.product.name,
        productStatus: ing.recipe.product.status,
        quantity: Number(ing.quantity),
        unit: ing.unit,
      })),
    };
  }

  async create(tenant: TenantContext, dto: CreateInventoryItemDto) {
    if (dto.categoryId) {
      await this.ensureCategory(tenant, dto.categoryId);
    }

    await this.assertUniqueItem(tenant, dto.name, dto.unit);

    const category = dto.categoryId
      ? await this.prisma.productCategory.findFirst({
          where: { id: dto.categoryId, companyId: tenant.companyId },
          select: { name: true },
        })
      : null;
    const shelfLifeDays =
      dto.shelfLifeDays !== undefined
        ? dto.shelfLifeDays
        : defaultShelfLifeDays(dto.name, category?.name);

    let expiresAt: Date | null = null;
    try {
      const expiryRaw =
        dto.expiresAt !== undefined
          ? dto.expiresAt
          : expiryDateFromShelfLife(shelfLifeDays);
      expiresAt = parseExpiryDate(expiryRaw) ?? null;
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
        shelfLifeDays,
        bottleMl:
          dto.bottleMl ??
          liquorFamilyForName(dto.name)?.bottleMl ??
          null,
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

    if (dto.name !== undefined || dto.unit !== undefined) {
      await this.assertUniqueItem(
        tenant,
        dto.name ?? existing.name,
        dto.unit ?? existing.unit,
        existing.id,
      );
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
    if (dto.shelfLifeDays !== undefined) {
      data.shelfLifeDays = dto.shelfLifeDays;
      if (dto.expiresAt === undefined) {
        try {
          data.expiresAt =
            parseExpiryDate(expiryDateFromShelfLife(dto.shelfLifeDays)) ?? null;
        } catch {
          throw new BadRequestException('Fecha de vencimiento inválida.');
        }
      }
    }
    if (dto.bottleMl !== undefined) data.bottleMl = dto.bottleMl;
    if (dto.behavior !== undefined) data.behavior = dto.behavior;
    if (dto.active !== undefined) data.active = dto.active;

    const family = liquorFamilyForName(existing.name);
    const row = await this.prisma.$transaction(async (tx) => {
      if (dto.asBottles && dto.quantity !== undefined && family) {
        await syncLiquorFamilyFromBottles(
          tx,
          tenant.companyId,
          family,
          dto.quantity,
          'Ajuste de botellas',
        );
      } else if (quantityDelta != null && !quantityDelta.isZero()) {
        await applyStockDelta(tx, {
          companyId: tenant.companyId,
          inventoryItemId: id,
          type: StockMoveType.ADJUSTMENT,
          delta: quantityDelta,
          userId: tenant.userId,
          note: 'Ajuste manual de cantidad',
        });
        if (family) {
          await reconcileLiquorFamilies(
            tx,
            tenant.companyId,
            [id],
            'Ajuste de familia de licor',
          );
        }
      }
      if (Object.keys(data).length === 0) {
        return tx.inventoryItem.findFirstOrThrow({
          where: { id },
          include: itemInclude,
        });
      }
      const updated = await tx.inventoryItem.update({
        where: { id },
        data,
        include: itemInclude,
      });
      if (
        family &&
        (dto.expiresAt !== undefined || dto.shelfLifeDays !== undefined)
      ) {
        await tx.inventoryItem.updateMany({
          where: {
            companyId: tenant.companyId,
            active: true,
            name: { in: family.members },
            id: { not: id },
          },
          data: {
            ...(dto.expiresAt !== undefined || dto.shelfLifeDays !== undefined
              ? { expiresAt: updated.expiresAt }
              : {}),
            ...(dto.shelfLifeDays !== undefined
              ? { shelfLifeDays: updated.shelfLifeDays }
              : {}),
          },
        });
      }
      return updated;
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
      const family = liquorFamilyForName(existing.name);
      if (dto.asBottles && family) {
        await syncLiquorFamilyFromBottles(
          tx,
          tenant.companyId,
          family,
          Number(target),
          dto.note?.trim() || 'Conteo físico de botellas',
        );
      } else {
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
        if (family) {
          await reconcileLiquorFamilies(
            tx,
            tenant.companyId,
            [id],
            'Ajuste de familia de licor',
          );
        }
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
      const family = liquorFamilyForName(existing.name);
      if (dto.asBottles && family) {
        const members = await tx.inventoryItem.findMany({
          where: {
            companyId: tenant.companyId,
            active: true,
            name: { in: family.members },
          },
          select: { quantity: true, unit: true },
        });
        const current = deriveBottleCount(
          members.map((item) => ({
            quantity: Number(item.quantity),
            unit: item.unit,
          })),
          family.bottleMl,
        );
        const next = outbound ? current - Number(qty) : current + Number(qty);
        if (next < 0) {
          throw new BadRequestException('No hay suficientes botellas.');
        }
        await syncLiquorFamilyFromBottles(
          tx,
          tenant.companyId,
          family,
          next,
          dto.note?.trim() || (type === StockMoveType.WASTE ? 'Merma' : 'Ajuste'),
        );
        return tx.inventoryItem.findFirstOrThrow({
          where: { id },
          include: itemInclude,
        });
      }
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
      if (family) {
        await reconcileLiquorFamilies(
          tx,
          tenant.companyId,
          [id],
          'Ajuste de familia de licor',
        );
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
      const key = `${normalizeSearch(item.name)}::${normalizeSearch(item.unit)}`;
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
      const key = `${normalizeSearch(item.name)}::${normalizeSearch(item.unit)}`;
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
