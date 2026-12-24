import { Prisma, StockMoveType } from '@prisma/client';
import { applyStockDelta } from './stock-ledger';
import { normalizeSearch } from './inventory-search';

export const OZ_TO_ML = 29.5735295625;

export type LiquorFamily = {
  key: string;
  displayName: string;
  bottleMl: number | null;
  members: string[];
  canonical: string[];
};

export const LIQUOR_FAMILIES: LiquorFamily[] = [
  {
    key: 'aguardiente-narino',
    displayName: 'Aguardiente Nariño',
    bottleMl: 375,
    members: [
      'Aguardiente Nariño',
      'Aguardiente Nariño botella',
      'Aguardiente Nariño / Amarillo (shot)',
    ],
    canonical: ['Aguardiente Nariño botella', 'Aguardiente Nariño'],
  },
  {
    key: 'aguardiente-amarillo',
    displayName: 'Aguardiente Amarillo',
    bottleMl: 375,
    members: ['Aguardiente Amarillo'],
    canonical: ['Aguardiente Amarillo'],
  },
  {
    key: 'ginebra-gordons',
    displayName: "Ginebra Gordon's",
    bottleMl: 750,
    members: ["Ginebra Gordon's", "Ginebra Gordon's (shot)", 'Ginebra (cóctel)'],
    canonical: ["Ginebra Gordon's"],
  },
  {
    key: 'beefeater',
    displayName: 'Beefeater',
    bottleMl: 1000,
    members: ['Beefeater'],
    canonical: ['Beefeater'],
  },
  {
    key: 'tequila-olmeca',
    displayName: 'Tequila Olmeca',
    bottleMl: 1000,
    members: ['Tequila Olmeca', 'Tequila (cóctel)'],
    canonical: ['Tequila Olmeca'],
  },
  {
    key: 'jose-cuervo',
    displayName: 'José Cuervo Especial Silver',
    bottleMl: 750,
    members: ['José Cuervo Especial Silver'],
    canonical: ['José Cuervo Especial Silver'],
  },
  {
    key: 'ron-caldas',
    displayName: 'Ron Viejo de Caldas',
    bottleMl: 750,
    members: ['Ron Viejo de Caldas', 'Ron (cóctel)'],
    canonical: ['Ron Viejo de Caldas'],
  },
  {
    key: 'bacardi',
    displayName: 'Bacardi Carta Blanca',
    bottleMl: 750,
    members: ['Bacardi Carta Blanca'],
    canonical: ['Bacardi Carta Blanca'],
  },
  {
    key: 'vodka-smirnoff',
    displayName: 'Vodka Smirnoff Tamarindo',
    bottleMl: 750,
    members: ['Vodka Smirnoff Tamarindo', 'Vodka (cóctel)'],
    canonical: ['Vodka Smirnoff Tamarindo'],
  },
  {
    key: 'whisky-old-parr',
    displayName: 'Whisky Old Parr',
    bottleMl: 750,
    members: [
      'Whisky Old Parr',
      'Whisky Old Parr (porción)',
      'Whisky para cóctel',
    ],
    canonical: ['Whisky Old Parr'],
  },
  {
    key: 'campari',
    displayName: 'Campari',
    bottleMl: 750,
    members: ['Campari'],
    canonical: ['Campari'],
  },
  {
    key: 'heretic',
    displayName: 'Licor de hierbas Heretic',
    bottleMl: 700,
    members: ['Licor de hierbas Heretic', 'Licor artesanal (cóctel)'],
    canonical: ['Licor de hierbas Heretic'],
  },
  {
    key: 'triple-sec',
    displayName: 'Triple Sec Savors',
    bottleMl: 750,
    members: ['Triple Sec Savors'],
    canonical: ['Triple Sec Savors'],
  },
  {
    key: 'duggans-dew',
    displayName: 'Duggans Dew',
    bottleMl: 700,
    members: ['Duggans Dew'],
    canonical: ['Duggans Dew'],
  },
  {
    key: 'tappan',
    displayName: 'Tappan cóctel',
    bottleMl: null,
    members: ['Tappan cóctel'],
    canonical: ['Tappan cóctel'],
  },
  {
    key: 'brandy-domecq',
    displayName: 'Brandy Domecq',
    bottleMl: 750,
    members: ['Brandy Domecq'],
    canonical: ['Brandy Domecq'],
  },
  {
    key: 'vino-tinto',
    displayName: 'Vino tinto',
    bottleMl: 1000,
    members: ['Vino tinto'],
    canonical: ['Vino tinto'],
  },
];

const FAMILY_BY_MEMBER = new Map<string, LiquorFamily>();
for (const family of LIQUOR_FAMILIES) {
  for (const member of family.members) {
    FAMILY_BY_MEMBER.set(normalizeSearch(member), family);
  }
}

export function liquorFamilyForName(name: string): LiquorFamily | null {
  return FAMILY_BY_MEMBER.get(normalizeSearch(name)) ?? null;
}

export function quantityToBottles(
  quantity: number,
  unit: string,
  bottleMl: number | null,
): number | null {
  if (!Number.isFinite(quantity)) return null;
  const u = unit.trim().toLowerCase();
  if (u === 'und' || u === 'botella' || u === 'botellas') return quantity;
  if (!bottleMl || bottleMl <= 0) return null;
  if (u === 'ml') return quantity / bottleMl;
  if (u === 'l' || u === 'lt') return (quantity * 1000) / bottleMl;
  if (u === 'oz') return (quantity * OZ_TO_ML) / bottleMl;
  return null;
}

export function bottlesToQuantity(
  bottles: number,
  unit: string,
  bottleMl: number | null,
): number | null {
  if (!Number.isFinite(bottles)) return null;
  const u = unit.trim().toLowerCase();
  if (u === 'und' || u === 'botella' || u === 'botellas') return bottles;
  if (!bottleMl || bottleMl <= 0) return null;
  if (u === 'ml') return bottles * bottleMl;
  if (u === 'l' || u === 'lt') return (bottles * bottleMl) / 1000;
  if (u === 'oz') return (bottles * bottleMl) / OZ_TO_ML;
  return null;
}

export function deriveBottleCount(
  members: Array<{ quantity: number; unit: string }>,
  bottleMl: number | null,
): number {
  const equivalents = members
    .map((member) => quantityToBottles(member.quantity, member.unit, bottleMl))
    .filter((value): value is number => value != null && value > 0);
  if (equivalents.length === 0) return 0;
  return Math.min(...equivalents);
}

export function roundBottleQty(value: number): number {
  return Math.round(value * 10000) / 10000;
}

type Tx = Prisma.TransactionClient;

export async function reconcileLiquorFamilies(
  tx: Tx,
  companyId: string,
  itemIds: string[],
  note: string,
): Promise<void> {
  if (itemIds.length === 0) return;
  const touched = await tx.inventoryItem.findMany({
    where: { companyId, id: { in: itemIds } },
    select: { id: true, name: true, quantity: true, unit: true, bottleMl: true },
  });
  const families = new Map<string, LiquorFamily>();
  for (const item of touched) {
    const family = liquorFamilyForName(item.name);
    if (family) families.set(family.key, family);
  }
  for (const family of families.values()) {
    const familyTouched = touched.filter(
      (item) => liquorFamilyForName(item.name)?.key === family.key,
    );
    const converted = familyTouched
      .map((item) =>
        quantityToBottles(
          Number(item.quantity),
          item.unit,
          item.bottleMl ?? family.bottleMl,
        ),
      )
      .filter((value): value is number => value != null);
    if (converted.length === 0) continue;
    const bottles = Math.min(...converted);
    await syncLiquorFamilyFromBottles(tx, companyId, family, bottles, note);
  }
}

export async function reconcileLiquorAfterSale(
  tx: Tx,
  companyId: string,
  saleId: string,
): Promise<void> {
  const moves = await tx.stockMove.findMany({
    where: { companyId, saleId },
    select: { inventoryItemId: true },
  });
  await reconcileLiquorFamilies(
    tx,
    companyId,
    [...new Set(moves.map((move) => move.inventoryItemId))],
    'Ajuste de familia de licor tras venta',
  );
}

export async function syncLiquorFamilyFromBottles(
  tx: Tx,
  companyId: string,
  family: LiquorFamily,
  bottles: number,
  note: string,
): Promise<void> {
  const members = await tx.inventoryItem.findMany({
    where: {
      companyId,
      active: true,
      name: { in: family.members },
    },
  });
  for (const member of members) {
    const next = bottlesToQuantity(bottles, member.unit, family.bottleMl);
    if (next == null) continue;
    const target = new Prisma.Decimal(roundBottleQty(next));
    const delta = target.minus(member.quantity);
    if (delta.isZero()) continue;
    await applyStockDelta(tx, {
      companyId,
      inventoryItemId: member.id,
      type: StockMoveType.ADJUSTMENT,
      delta,
      note,
    });
  }
}
