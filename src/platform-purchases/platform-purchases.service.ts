import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PaymentStatus, Prisma, StockMoveType } from '@prisma/client';
import {
  applyStockDelta,
  reverseStockMoves,
  weightedUnitCost,
} from '../common/stock-ledger';
import {
  bogotaDateKey,
  bogotaDayBounds,
  bogotaMonthBounds,
  parseBogotaDateInput,
} from '../common/bogota-time';
import { PrismaService } from '../prisma/prisma.service';
import type { TenantContext } from '../tenant/tenant.types';
import {
  CreatePurchaseLotDto,
  PurchaseLotLineInputDto,
  ReplacePurchaseLotLinesDto,
  UpdatePurchaseLotDto,
} from './dto/purchase-lot.dto';
import { parseExpiryDate } from '../common/inventory-expiry';

type ListParams = {
  page: number;
  limit: number;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
};

const lotInclude = {
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    include: {
      category: true,
      inventoryItem: true,
    },
  },
  inventoryItems: {
    where: { active: true },
    include: { category: true },
  },
} as const;

function lineTotalCOP(line: PurchaseLotLineInputDto): number {
  if (line.lineTotalCOP != null && line.lineTotalCOP >= 0) {
    return Math.round(line.lineTotalCOP);
  }
  return Math.round(line.quantityPurchased * line.purchaseUnitCostCOP);
}

function formatLotDisplayName(
  supplier: string | null,
  purchaseDate: Date,
  code: string,
  name: string | null,
): string {
  if (name?.trim()) return name.trim();
  const day = bogotaDateKey(purchaseDate);
  if (supplier?.trim()) return `${supplier.trim()} · ${day}`;
  return code;
}

@Injectable()
export class PlatformPurchasesService {
  constructor(private readonly prisma: PrismaService) {}

  private async nextLotCode(
    tenant: TenantContext,
    purchaseDate: Date,
  ): Promise<string> {
    const day = bogotaDateKey(purchaseDate).replace(/-/g, '');
    const prefix = `C-${day}-`;
    const existing = await this.prisma.purchaseLot.count({
      where: {
        companyId: tenant.companyId,
        code: { startsWith: prefix },
      },
    });
    return `${prefix}${String(existing + 1).padStart(3, '0')}`;
  }

  private formatListRow(
    lot: Prisma.PurchaseLotGetPayload<{ include: { lines: true } }>,
  ) {
    const displayName = formatLotDisplayName(
      lot.supplier,
      lot.purchaseDate,
      lot.code,
      lot.name,
    );
    return {
      id: lot.id,
      code: lot.code,
      name: lot.name,
      displayName,
      purchaseDate: lot.purchaseDate.toISOString(),
      supplier: lot.supplier,
      supplierId: lot.supplierId,
      notes: lot.notes,
      hasReceiptImage: Boolean(lot.receiptImageDataUrl?.trim()),
      itemCount: lot.itemCount,
      totalValue: lot.totalValue?.toString() ?? null,
      paymentMethod: lot.paymentMethod,
      paymentStatus: lot.paymentStatus,
      paidAt: lot.paidAt?.toISOString() ?? null,
      createdAt: lot.createdAt.toISOString(),
      updatedAt: lot.updatedAt.toISOString(),
    };
  }

  private formatDetail(
    lot: Prisma.PurchaseLotGetPayload<{ include: typeof lotInclude }>,
  ) {
    const purchaseLines = lot.lines.map((ln) => ({
      id: ln.id,
      inventoryItemId: ln.inventoryItemId,
      lineName: ln.lineName,
      categoryId: ln.categoryId,
      categoryName: ln.category?.name ?? null,
      quantityPurchased: ln.quantityPurchased.toString(),
      unit: ln.unit,
      purchaseUnitCostCOP: ln.purchaseUnitCostCOP.toString(),
      lineTotalCOP: ln.lineTotalCOP.toString(),
      linePurchaseTotalCOP: ln.lineTotalCOP.toString(),
      lineComment: ln.lineComment,
      expiresAt: ln.expiresAt
        ? ln.expiresAt.toISOString().slice(0, 10)
        : null,
      sortOrder: ln.sortOrder,
    }));

    const linesPurchaseTotalCOP = lot.lines.reduce(
      (sum, ln) => sum + Number(ln.lineTotalCOP),
      0,
    );
    const purchasedValueCOP =
      linesPurchaseTotalCOP > 0
        ? linesPurchaseTotalCOP
        : lot.totalValue != null
          ? Number(lot.totalValue)
          : 0;

    const items = lot.inventoryItems.map((inv) => {
      const line = lot.lines.find((l) => l.inventoryItemId === inv.id);
      return {
        id: inv.id,
        name: inv.name,
        categoryName: inv.category?.name ?? null,
        quantity: inv.quantity.toString(),
        unit: inv.unit,
        unitCost: inv.unitCost.toString(),
        inventoryBehavior: inv.behavior,
        purchaseLineId: line?.id ?? null,
        purchase: line
          ? {
              purchaseUnitCostCOP: line.purchaseUnitCostCOP.toString(),
              linePurchaseTotalCOP: line.lineTotalCOP.toString(),
            }
          : null,
      };
    });

    return {
      ...this.formatListRow(lot),
      receiptImageDataUrl: lot.receiptImageDataUrl?.trim() || null,
      purchaseLines,
      items,
      purchaseTotals: {
        linesPurchaseTotalCOP: String(Math.round(linesPurchaseTotalCOP)),
      },
      inventoryMetrics: {
        purchasedValueCOP: String(Math.round(purchasedValueCOP)),
        productsCount: items.length,
      },
    };
  }

  async getCalendar(tenant: TenantContext, year: number, month: number) {
    if (
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 2100 ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12
    ) {
      throw new BadRequestException('year/month fuera de rango.');
    }
    const { from: start, to: end } = bogotaMonthBounds(year, month);

    const rows = await this.prisma.purchaseLot.findMany({
      where: {
        companyId: tenant.companyId,
        purchaseDate: { gte: start, lt: end },
      },
      select: { purchaseDate: true, totalValue: true },
    });

    const byDay = new Map<string, { count: number; total: Prisma.Decimal }>();
    for (const r of rows) {
      const day = bogotaDateKey(r.purchaseDate);
      const amount = r.totalValue ?? new Prisma.Decimal(0);
      const prev = byDay.get(day);
      if (prev) {
        prev.count += 1;
        prev.total = prev.total.add(amount);
      } else {
        byDay.set(day, { count: 1, total: new Prisma.Decimal(amount) });
      }
    }

    const days = Array.from(byDay.entries())
      .map(([date, agg]) => ({
        date,
        count: agg.count,
        totalCOP: agg.total.toFixed(0),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return {
      year,
      month,
      days,
      totals: {
        count: rows.length,
        totalCOP: days
          .reduce((acc, d) => acc.add(d.totalCOP), new Prisma.Decimal(0))
          .toFixed(0),
      },
    };
  }

  async findAll(tenant: TenantContext, params: ListParams) {
    const page = Math.max(1, params.page);
    const limit = Math.min(100, Math.max(1, params.limit));
    const skip = (page - 1) * limit;

    const where: Prisma.PurchaseLotWhereInput = {
      companyId: tenant.companyId,
    };

    if (params.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { code: { contains: q, mode: 'insensitive' } },
        { name: { contains: q, mode: 'insensitive' } },
        { supplier: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
      ];
    }

    if (params.dateFrom?.trim() || params.dateTo?.trim()) {
      const purchaseDate: Prisma.DateTimeFilter = {};
      if (params.dateFrom?.trim()) {
        purchaseDate.gte = bogotaDayBounds(params.dateFrom.trim()).from;
      }
      if (params.dateTo?.trim()) {
        purchaseDate.lte = bogotaDayBounds(params.dateTo.trim()).to;
      }
      where.purchaseDate = purchaseDate;
    }

    const [total, rows] = await Promise.all([
      this.prisma.purchaseLot.count({ where }),
      this.prisma.purchaseLot.findMany({
        where,
        orderBy: { purchaseDate: 'desc' },
        skip,
        take: limit,
        include: { lines: true },
      }),
    ]);

    return {
      data: rows.map((r) => this.formatListRow(r)),
      meta: { page, limit, total, hasNextPage: skip + rows.length < total },
    };
  }

  async findOne(tenant: TenantContext, id: string) {
    const lot = await this.prisma.purchaseLot.findFirst({
      where: { id, companyId: tenant.companyId },
      include: lotInclude,
    });
    if (!lot) throw new NotFoundException('Lote de compra no encontrado');
    return this.formatDetail(lot);
  }

  private async resolveSupplier(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    rawName: string | null | undefined,
  ): Promise<{ supplierId: string | null; supplier: string | null }> {
    const name = rawName?.trim() || null;
    if (!name) return { supplierId: null, supplier: null };
    const existing = await tx.supplier.findFirst({
      where: {
        companyId: tenant.companyId,
        name: { equals: name, mode: 'insensitive' },
      },
    });
    if (existing) {
      if (!existing.active) {
        await tx.supplier.update({
          where: { id: existing.id },
          data: { active: true },
        });
      }
      return { supplierId: existing.id, supplier: existing.name };
    }
    const created = await tx.supplier.create({
      data: {
        companyId: tenant.companyId,
        name,
        active: true,
      },
    });
    return { supplierId: created.id, supplier: created.name };
  }

  private async persistLines(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    lotId: string,
    lotCode: string,
    lines: PurchaseLotLineInputDto[],
    mode: 'apply' | 'label-only' = 'apply',
  ) {
    let sum = 0;
    const createdInventoryIds: string[] = [];

    for (const [idx, line] of lines.entries()) {
      const total = lineTotalCOP(line);
      sum += total;
      let lineExpiresAt: Date | null = null;
      try {
        lineExpiresAt = parseExpiryDate(line.expiresAt) ?? null;
      } catch {
        throw new BadRequestException('Fecha de vencimiento inválida.');
      }

      let inventoryItemId = line.inventoryItemId?.trim() || null;
      if (inventoryItemId) {
        const inv = await tx.inventoryItem.findFirst({
          where: { id: inventoryItemId, companyId: tenant.companyId },
        });
        if (!inv) {
          throw new BadRequestException('Insumo inválido en línea de compra');
        }
      } else {
        const unit = line.unit.trim() || 'und';
        const matched = await tx.inventoryItem.findFirst({
          where: {
            companyId: tenant.companyId,
            active: true,
            name: { equals: line.lineName.trim(), mode: 'insensitive' },
            unit: { equals: unit, mode: 'insensitive' },
          },
          orderBy: { createdAt: 'asc' },
        });
        if (matched) {
          inventoryItemId = matched.id;
        }
      }
      if (!inventoryItemId) {
        const purchaseCost = new Prisma.Decimal(line.purchaseUnitCostCOP);
        const purchasedQty = new Prisma.Decimal(line.quantityPurchased);
        const inv = await tx.inventoryItem.create({
          data: {
            companyId: tenant.companyId,
            categoryId: line.categoryId?.trim() || null,
            name: line.lineName.trim(),
            unit: line.unit.trim() || 'und',
            unitCost: purchaseCost,
            quantity: mode === 'apply' ? new Prisma.Decimal(0) : purchasedQty,
            lotLabel: lotCode,
            purchaseLotId: lotId,
            expiresAt: lineExpiresAt,
            active: true,
          },
        });
        inventoryItemId = inv.id;
        createdInventoryIds.push(inv.id);
        if (mode === 'apply' && purchasedQty.gt(0)) {
          await applyStockDelta(tx, {
            companyId: tenant.companyId,
            inventoryItemId: inv.id,
            type: StockMoveType.PURCHASE,
            delta: purchasedQty,
            unit: line.unit.trim() || 'und',
            unitCost: purchaseCost,
            weightedUnitCost: purchaseCost,
            purchaseLotId: lotId,
            userId: tenant.userId,
            lotLabel: lotCode,
            note: lotCode,
          });
        }
      }

      await tx.purchaseLotLine.create({
        data: {
          companyId: tenant.companyId,
          purchaseLotId: lotId,
          inventoryItemId,
          categoryId: line.categoryId?.trim() || null,
          lineName: line.lineName.trim(),
          quantityPurchased: new Prisma.Decimal(line.quantityPurchased),
          unit: line.unit.trim() || 'und',
          purchaseUnitCostCOP: new Prisma.Decimal(line.purchaseUnitCostCOP),
          lineTotalCOP: new Prisma.Decimal(total),
          lineComment: line.lineComment?.trim() || null,
          expiresAt: lineExpiresAt,
          sortOrder: line.sortOrder ?? idx,
        },
      });

      if (inventoryItemId && !createdInventoryIds.includes(inventoryItemId)) {
        if (mode === 'label-only') {
          await tx.inventoryItem.update({
            where: { id: inventoryItemId },
            data: {
              purchaseLotId: lotId,
              lotLabel: lotCode,
              ...(lineExpiresAt ? { expiresAt: lineExpiresAt } : {}),
            },
          });
        } else {
          const current = await tx.inventoryItem.findFirst({
            where: { id: inventoryItemId, companyId: tenant.companyId },
          });
          if (!current) {
            throw new BadRequestException('Insumo inválido en línea de compra');
          }
          const add = new Prisma.Decimal(line.quantityPurchased);
          const purchaseCost = new Prisma.Decimal(line.purchaseUnitCostCOP);
          if (add.gt(0)) {
            await applyStockDelta(tx, {
              companyId: tenant.companyId,
              inventoryItemId: current.id,
              type: StockMoveType.PURCHASE,
              delta: add,
              unit: line.unit.trim() || current.unit,
              unitCost: purchaseCost,
              weightedUnitCost: weightedUnitCost(
                current.quantity,
                current.unitCost,
                add,
                purchaseCost,
              ),
              purchaseLotId: lotId,
              userId: tenant.userId,
              lotLabel: lotCode,
              note: lotCode,
            });
          } else {
            await tx.inventoryItem.update({
              where: { id: inventoryItemId },
              data: { purchaseLotId: lotId, lotLabel: lotCode },
            });
          }
          if (lineExpiresAt) {
            await tx.inventoryItem.update({
              where: { id: inventoryItemId },
              data: { expiresAt: lineExpiresAt },
            });
          }
        }
      }
    }

    return sum;
  }

  async createManual(tenant: TenantContext, dto: CreatePurchaseLotDto) {
    let purchaseDate: Date;
    try {
      purchaseDate = parseBogotaDateInput(dto.purchaseDate.trim());
    } catch {
      throw new BadRequestException('Fecha de compra inválida.');
    }
    const code = await this.nextLotCode(tenant, purchaseDate);
    const receiptImage = dto.receiptImageDataUrl?.trim() || null;
    const paymentStatus = dto.paymentStatus ?? PaymentStatus.PAID;
    const paymentMethod = dto.paymentMethod?.trim() || null;

    const lot = await this.prisma.$transaction(async (tx) => {
      const resolved = await this.resolveSupplier(tx, tenant, dto.supplier);
      const supplier = resolved.supplier;
      const name = supplier
        ? `${supplier} · ${bogotaDateKey(purchaseDate)}`
        : null;
      const row = await tx.purchaseLot.create({
        data: {
          companyId: tenant.companyId,
          code,
          name,
          purchaseDate,
          supplier,
          supplierId: resolved.supplierId,
          notes: dto.notes?.trim() || null,
          receiptImageDataUrl: receiptImage,
          paymentMethod,
          paymentStatus,
          paidAt: paymentStatus === PaymentStatus.PAID ? purchaseDate : null,
        },
      });

      let totalValue = 0;
      if (dto.lines?.length) {
        totalValue = await this.persistLines(
          tx,
          tenant,
          row.id,
          code,
          dto.lines,
        );
      }
      if (dto.totalValue != null) {
        totalValue = dto.totalValue;
      }

      const itemCount = dto.lines?.length ?? 0;
      return tx.purchaseLot.update({
        where: { id: row.id },
        data: {
          totalValue: new Prisma.Decimal(Math.round(totalValue)),
          itemCount,
        },
        include: lotInclude,
      });
    });

    return this.formatDetail(lot);
  }

  async update(
    tenant: TenantContext,
    id: string,
    dto: UpdatePurchaseLotDto,
  ) {
    const existing = await this.prisma.purchaseLot.findFirst({
      where: { id, companyId: tenant.companyId },
    });
    if (!existing) throw new NotFoundException('Lote de compra no encontrado');

    const data: Prisma.PurchaseLotUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name?.trim() || null;
    if (dto.purchaseDate !== undefined) {
      try {
        data.purchaseDate = parseBogotaDateInput(dto.purchaseDate);
      } catch {
        throw new BadRequestException('Fecha de compra inválida.');
      }
    }
    if (dto.notes !== undefined) data.notes = dto.notes?.trim() || null;
    if (dto.paymentMethod !== undefined) {
      data.paymentMethod = dto.paymentMethod?.trim() || null;
    }
    if (dto.paymentStatus !== undefined) {
      data.paymentStatus = dto.paymentStatus;
      data.paidAt =
        dto.paymentStatus === PaymentStatus.PAID
          ? existing.paidAt ?? new Date()
          : null;
    }
    if (dto.comment !== undefined) data.notes = dto.comment?.trim() || null;
    if (dto.totalValue !== undefined) {
      data.totalValue = new Prisma.Decimal(dto.totalValue);
    }
    if (dto.receiptImageDataUrl !== undefined) {
      data.receiptImageDataUrl = dto.receiptImageDataUrl?.trim() || null;
    }

    if (dto.supplier !== undefined) {
      const resolved = await this.prisma.$transaction((tx) =>
        this.resolveSupplier(tx, tenant, dto.supplier),
      );
      data.supplier = resolved.supplier;
      data.supplierRef = resolved.supplierId
        ? { connect: { id: resolved.supplierId } }
        : { disconnect: true };
    }

    await this.prisma.purchaseLot.update({ where: { id }, data });
    return this.findOne(tenant, id);
  }

  async replacePurchaseLotLines(
    tenant: TenantContext,
    id: string,
    dto: ReplacePurchaseLotLinesDto,
  ) {
    const existing = await this.prisma.purchaseLot.findFirst({
      where: { id, companyId: tenant.companyId },
    });
    if (!existing) throw new NotFoundException('Lote de compra no encontrado');

    const lot = await this.prisma.$transaction(async (tx) => {
      const ledgerCount = await tx.stockMove.count({
        where: {
          companyId: tenant.companyId,
          purchaseLotId: id,
          type: StockMoveType.PURCHASE,
        },
      });
      if (ledgerCount > 0) {
        await reverseStockMoves(tx, {
          companyId: tenant.companyId,
          purchaseLotId: id,
          type: StockMoveType.PURCHASE,
        });
      }
      await tx.purchaseLotLine.deleteMany({ where: { purchaseLotId: id } });
      const sum = await this.persistLines(
        tx,
        tenant,
        id,
        existing.code,
        dto.lines,
        ledgerCount > 0 ? 'apply' : 'label-only',
      );
      const totalValue =
        dto.expectedTotalValueCOP != null
          ? Math.round(dto.expectedTotalValueCOP)
          : sum;
      return tx.purchaseLot.update({
        where: { id },
        data: {
          totalValue: new Prisma.Decimal(totalValue),
          itemCount: dto.lines.length,
        },
        include: lotInclude,
      });
    });

    return this.formatDetail(lot);
  }

  async listDistinctSuppliers(tenant: TenantContext) {
    const catalog = await this.prisma.supplier.findMany({
      where: { companyId: tenant.companyId, active: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const rows = await this.prisma.purchaseLot.findMany({
      where: {
        companyId: tenant.companyId,
        supplier: { not: null },
      },
      select: { supplier: true },
      distinct: ['supplier'],
      orderBy: { supplier: 'asc' },
    });
    const names = new Set<string>();
    for (const row of catalog) names.add(row.name);
    for (const row of rows) {
      const name = row.supplier?.trim();
      if (name) names.add(name);
    }
    return {
      suppliers: [...names].sort((a, b) => a.localeCompare(b, 'es')),
      catalog,
    };
  }
}
