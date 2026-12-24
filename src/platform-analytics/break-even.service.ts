import { Injectable } from '@nestjs/common';
import { OperatingExpenseKind, Prisma } from '@prisma/client';
import { bogotaDateKey } from '../common/bogota-time';
import { PrismaService } from '../prisma/prisma.service';
import type { TenantContext } from '../tenant/tenant.types';
import {
  BREAK_EVEN_FALLBACK_HOURLY_RATE,
  BREAK_EVEN_FALLBACK_OPEN_DAYS,
  BREAK_EVEN_PROFIT_RATE,
  BREAK_EVEN_SHIFT_HOURS,
  ceilUnits,
  isLaborCostName,
  lastCompleteMonthKey,
  monthBoundsUtc,
} from './break-even.math';

type ProductKind = 'perro' | 'hervido';

type CostLine = {
  name: string;
  quantity: number | null;
  unit: string;
  lineTotalCOP: number;
};

type ProductPlan = {
  kind: ProductKind;
  productId: string;
  productName: string;
  salePriceCOP: number;
  recipeId: string | null;
  materialsCOP: number;
  servicesCOP: number;
  laborInRecipeCOP: number;
  productionCOP: number;
  variableCOP: number;
  contributionCOP: number;
  soldThisMonth: number;
  soldLastMonth: number;
  breakEvenMonth: number;
  breakEvenDay: number;
  profitMonth: number;
  profitDay: number;
  optimization: {
    productionCOP: number;
    variableCOP: number;
    contributionCOP: number;
    breakEvenMonth: number;
    profitMonth: number;
    notes: string[];
  } | null;
  lines: CostLine[];
  assumptions: string[];
};

const PRODUCT_MATCHERS: Array<{
  kind: ProductKind;
  names: string[];
  saleHints: string[];
}> = [
  {
    kind: 'perro',
    names: ['Hot dog grande'],
    saleHints: ['hot dog grande', 'perro grande'],
  },
  {
    kind: 'hervido',
    names: ['Hervido'],
    saleHints: ['hervido'],
  },
];

@Injectable()
export class BreakEvenService {
  constructor(private readonly prisma: PrismaService) {}

  async getPlan(tenant: TenantContext) {
    const today = bogotaDateKey(new Date());
    const currentMonth = today.slice(0, 7);
    const lastMonth = lastCompleteMonthKey(today);
    const lastBounds = monthBoundsUtc(lastMonth);
    const currentBounds = monthBoundsUtc(currentMonth);

    const [staff, lastSaleDays, currentSaleDays, lastShiftPay, expenses, products] =
      await Promise.all([
        this.prisma.staffMember.findMany({
          where: { companyId: tenant.companyId, active: true },
          select: { defaultHourlyRate: true },
        }),
        this.countSaleDays(tenant.companyId, lastBounds.from, lastBounds.to),
        this.countSaleDays(
          tenant.companyId,
          currentBounds.from,
          currentBounds.to,
        ),
        this.prisma.staffShift.aggregate({
          where: {
            companyId: tenant.companyId,
            shiftDate: {
              gte: new Date(`${lastMonth}-01T00:00:00.000Z`),
              lt: new Date(`${currentMonth}-01T00:00:00.000Z`),
            },
          },
          _sum: { totalPayCOP: true },
        }),
        this.loadUtilities(tenant.companyId, currentMonth, lastMonth),
        this.prisma.product.findMany({
          where: {
            companyId: tenant.companyId,
            status: 'ACTIVE',
            name: { in: PRODUCT_MATCHERS.flatMap((m) => m.names) },
          },
          include: {
            recipe: {
              include: {
                ingredients: {
                  orderBy: { sortOrder: 'asc' },
                  include: { inventoryItem: true },
                },
                costs: { orderBy: { sortOrder: 'asc' } },
              },
            },
          },
        }),
      ]);

    const hourlyRateCOP = Math.max(
      BREAK_EVEN_FALLBACK_HOURLY_RATE,
      ...staff.map((s) => Number(s.defaultHourlyRate) || 0),
    );
    const openDays =
      lastSaleDays > 0 ? lastSaleDays : BREAK_EVEN_FALLBACK_OPEN_DAYS;
    const recordedLaborCOP = Math.round(Number(lastShiftPay._sum.totalPayCOP ?? 0));
    const estimatedLaborCOP = Math.round(
      openDays * BREAK_EVEN_SHIFT_HOURS * hourlyRateCOP,
    );
    const laborCOP = recordedLaborCOP > 0 ? recordedLaborCOP : estimatedLaborCOP;
    const utilitiesCOP = expenses.totalCOP;
    const fixedCOP = laborCOP + utilitiesCOP;
    const profitTargetCOP = Math.round(fixedCOP * BREAK_EVEN_PROFIT_RATE);

    const plans: ProductPlan[] = [];
    for (const matcher of PRODUCT_MATCHERS) {
      const product = products.find((p) => matcher.names.includes(p.name));
      if (!product) continue;
      const soldThisMonth = await this.countSold(
        tenant.companyId,
        product.id,
        matcher.saleHints,
        currentBounds.from,
        currentBounds.to,
      );
      const soldLastMonth = await this.countSold(
        tenant.companyId,
        product.id,
        matcher.saleHints,
        lastBounds.from,
        lastBounds.to,
      );
      plans.push(
        this.buildProductPlan({
          kind: matcher.kind,
          product,
          soldThisMonth,
          soldLastMonth,
          openDays,
          fixedCOP,
          profitTargetCOP,
        }),
      );
    }

    return {
      asOf: today,
      monthKey: currentMonth,
      basisMonth: lastMonth,
      excludeRent: true,
      excludeAdmin: true,
      assumptions: {
        shiftHours: BREAK_EVEN_SHIFT_HOURS,
        hourlyRateCOP,
        openDays,
        laborSource: recordedLaborCOP > 0 ? 'turnos' : 'estimado',
        kwhCOP: 1000,
        profitRate: BREAK_EVEN_PROFIT_RATE,
      },
      costs: {
        laborCOP,
        estimatedLaborCOP,
        recordedLaborCOP,
        aguaCOP: expenses.aguaCOP,
        energiaCOP: expenses.energiaCOP,
        internetCOP: expenses.internetCOP,
        otherCOP: expenses.otherCOP,
        utilitiesCOP,
        fixedCOP,
        profitTargetCOP,
        missingEnergy: expenses.energiaCOP <= 0,
        utilitySources: expenses.sources,
      },
      currentSaleDays,
      products: plans,
    };
  }

  private buildProductPlan(args: {
    kind: ProductKind;
    product: {
      id: string;
      name: string;
      salePrice: Prisma.Decimal;
      recipe: {
        id: string;
        recipeYield: Prisma.Decimal;
        ingredients: Array<{
          quantity: Prisma.Decimal;
          unit: string;
          inventoryItem: { name: string; unitCost: Prisma.Decimal };
        }>;
        costs: Array<{
          name: string;
          quantity: Prisma.Decimal | null;
          unit: string;
          lineTotalCOP: Prisma.Decimal;
        }>;
      } | null;
    };
    soldThisMonth: number;
    soldLastMonth: number;
    openDays: number;
    fixedCOP: number;
    profitTargetCOP: number;
  }): ProductPlan {
    const salePriceCOP = Math.round(Number(args.product.salePrice) || 0);
    const recipe = args.product.recipe;
    const yieldNum = recipe ? Number(recipe.recipeYield) || 1 : 1;
    const lines: CostLine[] = [];
    let materials = 0;
    let services = 0;
    let laborInRecipe = 0;

    if (recipe) {
      for (const ing of recipe.ingredients) {
        const qty = Number(ing.quantity) / yieldNum;
        const line = qty * Number(ing.inventoryItem.unitCost);
        materials += line;
        lines.push({
          name: ing.inventoryItem.name,
          quantity: qty,
          unit: ing.unit,
          lineTotalCOP: Math.round(line),
        });
      }
      for (const cost of recipe.costs) {
        const line = Number(cost.lineTotalCOP) / yieldNum;
        if (isLaborCostName(cost.name)) laborInRecipe += line;
        else services += line;
        lines.push({
          name: cost.name,
          quantity: cost.quantity == null ? null : Number(cost.quantity),
          unit: cost.unit,
          lineTotalCOP: Math.round(line),
        });
      }
    }

    const materialsCOP = Math.round(materials);
    const servicesCOP = Math.round(services);
    const laborInRecipeCOP = Math.round(laborInRecipe);
    const productionCOP = materialsCOP + servicesCOP + laborInRecipeCOP;
    const variableCOP = materialsCOP + servicesCOP;
    const contributionCOP = salePriceCOP - variableCOP;
    const optimization = this.optimize(args.kind, {
      salePriceCOP,
      materialsCOP,
      servicesCOP,
      laborInRecipeCOP,
      lines,
      openDays: args.openDays,
      fixedCOP: args.fixedCOP,
      profitTargetCOP: args.profitTargetCOP,
    });

    return {
      kind: args.kind,
      productId: args.product.id,
      productName: args.product.name,
      salePriceCOP,
      recipeId: recipe?.id ?? null,
      materialsCOP,
      servicesCOP,
      laborInRecipeCOP,
      productionCOP,
      variableCOP,
      contributionCOP,
      soldThisMonth: args.soldThisMonth,
      soldLastMonth: args.soldLastMonth,
      breakEvenMonth: ceilUnits(args.fixedCOP, contributionCOP),
      breakEvenDay: ceilUnits(
        args.fixedCOP / Math.max(args.openDays, 1),
        contributionCOP,
      ),
      profitMonth: ceilUnits(
        args.fixedCOP + args.profitTargetCOP,
        contributionCOP,
      ),
      profitDay: ceilUnits(
        (args.fixedCOP + args.profitTargetCOP) / Math.max(args.openDays, 1),
        contributionCOP,
      ),
      optimization,
      lines,
      assumptions:
        args.kind === 'perro'
          ? [
              'Receta de Hot dog grande, sin administración.',
              'La mano de obra del turno se cubre con las ventas del mes, no se suma otra vez por unidad.',
            ]
          : [
              'Hervido con ½ lulo, ½ maracuyá, limón, 20 g de azúcar, 2 oz de licor artesanal y vaso.',
              'Tanda de 8 hervidos, 20 min de hornilla a 1,5 kW y $1.000 el kWh.',
              '4 min de operador por vaso; el turno del mes se cubre aparte.',
            ],
    };
  }

  private optimize(
    kind: ProductKind,
    args: {
      salePriceCOP: number;
      materialsCOP: number;
      servicesCOP: number;
      laborInRecipeCOP: number;
      lines: CostLine[];
      openDays: number;
      fixedCOP: number;
      profitTargetCOP: number;
    },
  ): ProductPlan['optimization'] {
    if (kind === 'perro') {
      const ripio = args.lines.find((l) => /jalape/i.test(l.name));
      const napkins = args.lines.find((l) => /servilleta/i.test(l.name));
      const pan = args.lines.find((l) => /pan/i.test(l.name));
      let materials = args.materialsCOP;
      const notes = [
        'Bajar el ripio de 4 a 3 cucharas.',
        'Usar 1 servilleta por perro.',
        'Armar 2 perros en 5 minutos.',
      ];
      if (ripio) materials -= Math.round(ripio.lineTotalCOP * 0.25);
      if (napkins) materials -= Math.round(napkins.lineTotalCOP * 0.5);
      if (pan && pan.lineTotalCOP > 900) {
        materials -= Math.round(pan.lineTotalCOP - 900);
        notes.unshift('Pasar a pan de perro cerca de $900.');
      }
      const labor = Math.round(args.laborInRecipeCOP / 2);
      const productionCOP = materials + args.servicesCOP + labor;
      const variableCOP = materials + args.servicesCOP;
      const contributionCOP = args.salePriceCOP - variableCOP;
      return {
        productionCOP,
        variableCOP,
        contributionCOP,
        breakEvenMonth: ceilUnits(args.fixedCOP, contributionCOP),
        profitMonth: ceilUnits(
          args.fixedCOP + args.profitTargetCOP,
          contributionCOP,
        ),
        notes,
      };
    }

    const cup = args.lines.find((l) => /vaso/i.test(l.name));
    const liquor = args.lines.find((l) => /licor/i.test(l.name));
    const energy = args.lines.find((l) => /energ/i.test(l.name));
    let materials = args.materialsCOP;
    let services = args.servicesCOP;
    const notes = [
      'Servir en vaso de vidrio.',
      'Bajar el licor de 2 oz a 1,5 oz.',
      'Hacer tandas de 10 hervidos.',
    ];
    if (cup) materials -= cup.lineTotalCOP;
    if (liquor) materials -= Math.round(liquor.lineTotalCOP * 0.25);
    if (energy) services -= Math.round(energy.lineTotalCOP * 0.2);
    const labor = Math.round(args.laborInRecipeCOP * 0.8);
    const productionCOP = materials + services + labor;
    const variableCOP = materials + services;
    const contributionCOP = args.salePriceCOP - variableCOP;
    return {
      productionCOP,
      variableCOP,
      contributionCOP,
      breakEvenMonth: ceilUnits(args.fixedCOP, contributionCOP),
      profitMonth: ceilUnits(
        args.fixedCOP + args.profitTargetCOP,
        contributionCOP,
      ),
      notes,
    };
  }

  private async countSaleDays(companyId: string, from: Date, to: Date) {
    const rows = await this.prisma.$queryRaw<Array<{ days: number }>>`
      SELECT COUNT(DISTINCT (sale_date AT TIME ZONE 'America/Bogota')::date)::int AS days
      FROM sales
      WHERE company_id = ${companyId}
        AND sale_date >= ${from}
        AND sale_date < ${to}
    `;
    return Number(rows[0]?.days ?? 0);
  }

  private async countSold(
    companyId: string,
    productId: string,
    hints: string[],
    from: Date,
    to: Date,
  ) {
    const lines = await this.prisma.saleLine.findMany({
      where: {
        sale: { companyId, saleDate: { gte: from, lt: to } },
        OR: [
          { productId },
          ...hints.map((hint) => ({
            productName: { contains: hint, mode: 'insensitive' as const },
          })),
        ],
      },
      select: { quantity: true, productName: true, productId: true },
    });
    return lines.reduce((sum, line) => {
      if (line.productId === productId) return sum + Number(line.quantity);
      if (line.productId) return sum;
      const name = (line.productName ?? '').trim().toLowerCase();
      if (name.includes('+') || name.includes('jarra') || name.includes('peque')) {
        return sum;
      }
      if (hints.some((hint) => name === hint)) return sum + Number(line.quantity);
      return sum;
    }, 0);
  }

  private async loadUtilities(
    companyId: string,
    currentMonth: string,
    lastMonth: string,
  ) {
    const months = [currentMonth, lastMonth];
    const rows = await this.prisma.operatingExpense.findMany({
      where: {
        companyId,
        expenseMonth: {
          in: months.map((m) => new Date(`${m}-01T00:00:00.000Z`)),
        },
      },
    });
    const pick = (kind: OperatingExpenseKind) => {
      const current = rows.find(
        (r) =>
          r.kind === kind && r.expenseMonth.toISOString().slice(0, 7) === currentMonth,
      );
      const previous = rows.find(
        (r) =>
          r.kind === kind && r.expenseMonth.toISOString().slice(0, 7) === lastMonth,
      );
      return Math.round(Number((current ?? previous)?.amountCOP ?? 0));
    };

    let aguaCOP = pick(OperatingExpenseKind.AGUA);
    let energiaCOP = pick(OperatingExpenseKind.ENERGIA);
    let internetCOP = pick(OperatingExpenseKind.INTERNET);
    const otherCOP =
      pick(OperatingExpenseKind.OTHER) +
      pick(OperatingExpenseKind.GAS) +
      pick(OperatingExpenseKind.ASEO);
    const sources: string[] = [];
    if (aguaCOP) sources.push('Recibo de agua cargado en gastos');
    if (energiaCOP) sources.push('Recibo de energía cargado en gastos');
    if (internetCOP) sources.push('Recibo de internet cargado en gastos');

    if (!aguaCOP || !internetCOP || !energiaCOP) {
      const purchases = await this.prisma.purchaseLotLine.findMany({
        where: {
          companyId,
          OR: [
            { lineName: { contains: 'Recibo del agua', mode: 'insensitive' } },
            { lineName: { contains: 'Internet Claro', mode: 'insensitive' } },
            { lineName: { contains: 'Cedenar', mode: 'insensitive' } },
            { lineName: { contains: 'energía', mode: 'insensitive' } },
            { lineName: { contains: 'energia', mode: 'insensitive' } },
          ],
        },
        select: {
          lineName: true,
          lineTotalCOP: true,
          purchaseLot: { select: { purchaseDate: true } },
        },
        orderBy: { createdAt: 'desc' },
      });
      const latest = (test: (name: string) => boolean) =>
        purchases.find((p) => test(p.lineName.toLowerCase()));
      if (!aguaCOP) {
        const row = latest((n) => n.includes('recibo del agua'));
        if (row) {
          aguaCOP = Math.round(Number(row.lineTotalCOP));
          sources.push(
            `Agua tomada de la compra del ${bogotaDateKey(row.purchaseLot.purchaseDate)}`,
          );
        }
      }
      if (!internetCOP) {
        const row = latest((n) => n.includes('internet claro'));
        if (row) {
          internetCOP = Math.round(Number(row.lineTotalCOP));
          sources.push(
            `Internet tomado de la compra del ${bogotaDateKey(row.purchaseLot.purchaseDate)}`,
          );
        }
      }
      if (!energiaCOP) {
        const row = latest(
          (n) =>
            n.includes('cedenar') || n.includes('energía') || n.includes('energia'),
        );
        if (row) {
          energiaCOP = Math.round(Number(row.lineTotalCOP));
          sources.push(
            `Energía tomada de la compra del ${bogotaDateKey(row.purchaseLot.purchaseDate)}`,
          );
        }
      }
    }

    return {
      aguaCOP,
      energiaCOP,
      internetCOP,
      otherCOP,
      totalCOP: aguaCOP + energiaCOP + internetCOP + otherCOP,
      sources,
    };
  }
}
