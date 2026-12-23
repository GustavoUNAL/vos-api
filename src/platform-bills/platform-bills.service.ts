import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OperatingExpenseKind,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { TenantContext } from '../tenant/tenant.types';
import type { CreateBillDto, UpdateBillDto } from './dto/bill.dto';

function monthStartDate(raw: string): Date {
  const trimmed = raw.trim();
  const ym = trimmed.length === 7 ? `${trimmed}-01` : trimmed;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ym)) {
    throw new BadRequestException('expenseMonth inválido (usa YYYY-MM)');
  }
  return new Date(`${ym.slice(0, 7)}-01T00:00:00.000Z`);
}

function monthKeyFromDate(d: Date): string {
  return d.toISOString().slice(0, 7);
}

function dateOnly(raw: string | null | undefined): Date | null {
  if (!raw?.trim()) return null;
  const key = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) {
    throw new BadRequestException('Fecha inválida');
  }
  return new Date(`${key}T00:00:00.000Z`);
}

@Injectable()
export class PlatformBillsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    tenant: TenantContext,
    opts?: { expenseMonth?: string; status?: string },
  ) {
    const where: Prisma.BillWhereInput = { companyId: tenant.companyId };
    if (opts?.expenseMonth?.trim()) {
      where.expenseMonth = monthStartDate(opts.expenseMonth);
    }
    if (opts?.status === 'PENDING' || opts?.status === 'PAID') {
      where.paymentStatus = opts.status;
    }
    const rows = await this.prisma.bill.findMany({
      where,
      orderBy: [{ paymentStatus: 'asc' }, { dueDate: 'asc' }, { createdAt: 'desc' }],
    });
    const pendingCOP = rows
      .filter((r) => r.paymentStatus === PaymentStatus.PENDING)
      .reduce((sum, r) => sum + Number(r.amountCOP), 0);
    const paidCOP = rows
      .filter((r) => r.paymentStatus === PaymentStatus.PAID)
      .reduce((sum, r) => sum + Number(r.amountCOP), 0);
    return {
      data: rows.map((r) => this.serialize(r)),
      totals: {
        count: rows.length,
        pendingCOP: Math.round(pendingCOP),
        paidCOP: Math.round(paidCOP),
      },
    };
  }

  async create(tenant: TenantContext, dto: CreateBillDto) {
    const month = monthStartDate(dto.expenseMonth);
    const status = dto.paymentStatus ?? PaymentStatus.PENDING;
    const vendor = dto.vendor?.trim() || null;
    const supplierId = await this.resolveSupplierId(tenant, vendor);
    const paidAt =
      status === PaymentStatus.PAID
        ? dto.paidAt
          ? new Date(dto.paidAt)
          : new Date()
        : null;
    const row = await this.prisma.bill.create({
      data: {
        companyId: tenant.companyId,
        kind: dto.kind,
        vendor,
        supplierId,
        amountCOP: new Prisma.Decimal(Math.round(dto.amountCOP)),
        expenseMonth: month,
        dueDate: dateOnly(dto.dueDate),
        paidAt,
        paymentMethod: dto.paymentMethod?.trim() || null,
        paymentStatus: status,
        notes: dto.notes?.trim() || null,
        receiptImageDataUrl: dto.receiptImageDataUrl?.trim() || null,
      },
    });
    await this.syncMonthExpense(tenant, row.kind, row.expenseMonth);
    return this.serialize(row);
  }

  async update(tenant: TenantContext, id: string, dto: UpdateBillDto) {
    const existing = await this.prisma.bill.findFirst({
      where: { id, companyId: tenant.companyId },
    });
    if (!existing) throw new NotFoundException('Recibo no encontrado');

    const nextStatus = dto.paymentStatus ?? existing.paymentStatus;
    const vendor =
      dto.vendor !== undefined ? dto.vendor?.trim() || null : existing.vendor;
    const supplierId =
      dto.vendor !== undefined
        ? await this.resolveSupplierId(tenant, vendor)
        : existing.supplierId;

    const row = await this.prisma.bill.update({
      where: { id },
      data: {
        kind: dto.kind ?? existing.kind,
        vendor,
        supplierId,
        amountCOP:
          dto.amountCOP != null
            ? new Prisma.Decimal(Math.round(dto.amountCOP))
            : existing.amountCOP,
        expenseMonth: dto.expenseMonth
          ? monthStartDate(dto.expenseMonth)
          : existing.expenseMonth,
        dueDate:
          dto.dueDate !== undefined ? dateOnly(dto.dueDate) : existing.dueDate,
        paymentMethod:
          dto.paymentMethod !== undefined
            ? dto.paymentMethod?.trim() || null
            : existing.paymentMethod,
        paymentStatus: nextStatus,
        paidAt:
          nextStatus === PaymentStatus.PAID
            ? dto.paidAt
              ? new Date(dto.paidAt)
              : existing.paidAt ?? new Date()
            : null,
        notes: dto.notes !== undefined ? dto.notes?.trim() || null : existing.notes,
        receiptImageDataUrl:
          dto.receiptImageDataUrl !== undefined
            ? dto.receiptImageDataUrl?.trim() || null
            : existing.receiptImageDataUrl,
      },
    });
    await this.syncMonthExpense(tenant, existing.kind, existing.expenseMonth);
    if (
      row.kind !== existing.kind ||
      row.expenseMonth.getTime() !== existing.expenseMonth.getTime()
    ) {
      await this.syncMonthExpense(tenant, row.kind, row.expenseMonth);
    }
    return this.serialize(row);
  }

  async markPaid(
    tenant: TenantContext,
    id: string,
    paymentMethod?: string,
  ) {
    return this.update(tenant, id, {
      paymentStatus: PaymentStatus.PAID,
      paymentMethod: paymentMethod ?? undefined,
      paidAt: new Date().toISOString(),
    });
  }

  async remove(tenant: TenantContext, id: string) {
    const existing = await this.prisma.bill.findFirst({
      where: { id, companyId: tenant.companyId },
    });
    if (!existing) throw new NotFoundException('Recibo no encontrado');
    await this.prisma.bill.delete({ where: { id } });
    await this.syncMonthExpense(tenant, existing.kind, existing.expenseMonth);
    return { ok: true };
  }

  private async resolveSupplierId(
    tenant: TenantContext,
    vendor: string | null,
  ): Promise<string | null> {
    if (!vendor) return null;
    const existing = await this.prisma.supplier.findFirst({
      where: {
        companyId: tenant.companyId,
        name: { equals: vendor, mode: 'insensitive' },
      },
    });
    if (existing) return existing.id;
    const created = await this.prisma.supplier.create({
      data: { companyId: tenant.companyId, name: vendor, active: true },
    });
    return created.id;
  }

  /** Suma recibos pagados del mes al gasto operativo que usa Finanzas. */
  private async syncMonthExpense(
    tenant: TenantContext,
    kind: OperatingExpenseKind,
    expenseMonth: Date,
  ) {
    const billCount = await this.prisma.bill.count({
      where: { companyId: tenant.companyId, kind, expenseMonth },
    });
    // Si ya no queda ningún recibo de ese tipo en el mes, el monto
    // sincronizado no puede seguir inflando Finanzas.
    if (billCount === 0) {
      await this.prisma.operatingExpense.deleteMany({
        where: { companyId: tenant.companyId, kind, expenseMonth },
      });
      return;
    }
    const paid = await this.prisma.bill.aggregate({
      where: {
        companyId: tenant.companyId,
        kind,
        expenseMonth,
        paymentStatus: PaymentStatus.PAID,
      },
      _sum: { amountCOP: true },
    });
    const amount = Math.round(Number(paid._sum.amountCOP ?? 0));
    if (amount <= 0) {
      await this.prisma.operatingExpense.deleteMany({
        where: { companyId: tenant.companyId, kind, expenseMonth },
      });
      return;
    }
    await this.prisma.operatingExpense.upsert({
      where: {
        companyId_kind_expenseMonth: {
          companyId: tenant.companyId,
          kind,
          expenseMonth,
        },
      },
      create: {
        companyId: tenant.companyId,
        kind,
        expenseMonth,
        amountCOP: new Prisma.Decimal(amount),
      },
      update: { amountCOP: new Prisma.Decimal(amount) },
    });
  }

  private serialize(row: {
    id: string;
    kind: OperatingExpenseKind;
    vendor: string | null;
    supplierId: string | null;
    amountCOP: Prisma.Decimal;
    expenseMonth: Date;
    dueDate: Date | null;
    paidAt: Date | null;
    paymentMethod: string | null;
    paymentStatus: PaymentStatus;
    notes: string | null;
    receiptImageDataUrl: string | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      kind: row.kind,
      vendor: row.vendor,
      supplierId: row.supplierId,
      amountCOP: Math.round(Number(row.amountCOP)),
      expenseMonth: monthKeyFromDate(row.expenseMonth),
      dueDate: row.dueDate ? row.dueDate.toISOString().slice(0, 10) : null,
      paidAt: row.paidAt?.toISOString() ?? null,
      paymentMethod: row.paymentMethod,
      paymentStatus: row.paymentStatus,
      notes: row.notes,
      hasReceiptImage: Boolean(row.receiptImageDataUrl?.trim()),
      receiptImageDataUrl: row.receiptImageDataUrl?.trim() || null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
