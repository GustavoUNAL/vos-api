import { normalizeSearch } from './inventory-search';
import { liquorFamilyForName } from './liquor-stock';
import { addDaysKey, bogotaTodayKey } from './inventory-expiry';

/** Días de vida útil sugeridos. `null` = no vence (aseo, empaque, desechables). */
const SHELF_LIFE_BY_NAME: Record<string, number | null> = {
  aceitunas: 30,
  'agua sin gas 310 ml': 180,
  'aguardiente amarillo': 730,
  'aguardiente narino': 730,
  'aguardiente narino botella': 730,
  'aguardiente narino amarillo shot': 730,
  azucar: 730,
  'bacardi carta blanca': 730,
  beefeater: 730,
  'bolsas de basura': null,
  'brandy domecq': 730,
  'cafe molido': 90,
  campari: 730,
  canela: 365,
  'cebolla cabezona': 21,
  cerezas: 90,
  'cerveza aguila': 180,
  'cerveza budweiser': 180,
  'cerveza club colombia': 180,
  'cerveza corona cero': 180,
  'cerveza corona extra': 180,
  'cerveza coronita': 180,
  'cerveza michelob ultra en botella': 180,
  'cerveza poker': 180,
  'cerveza stella artois en botella': 180,
  chocolate: 180,
  'ciento de cajas de carton para perro': null,
  cigarrillos: 365,
  'clavo dulce la garza': 365,
  'coca cola': 180,
  'duggans dew': 730,
  esponja: null,
  'gaseosa quatro de lata': 180,
  'ginebra coctel': 730,
  'ginebra gordon s': 730,
  'ginebra gordon s shot': 730,
  'h2oh limonata': 180,
  hielo: 1,
  hierbabuena: 4,
  huevos: 21,
  jabon: null,
  'jamon mixto': 7,
  'jose cuervo especial silver': 730,
  'jugo tropicana': 10,
  'leche entera': 7,
  lechuga: 5,
  'licor artesanal coctel': 730,
  'licor de hierbas heretic': 730,
  limon: 14,
  'lonchas colacteos': 14,
  lulo: 7,
  mantequilla: 30,
  maracuya: 7,
  'margarina la fina': 90,
  'mayonesa del huerto x 1 kg': 60,
  miel: 365,
  'mostaza bary': 180,
  'natu malta 200 ml': 180,
  'pan bimbo super perro': 7,
  'pan la doce perro': 5,
  'pan sandwich': 7,
  'papa jalapena x und paquete': 90,
  'papel parafinado impreso bolsa comudasbrapidas x 100und': null,
  'paquete de servilletas 600 und': null,
  'ron coctel': 730,
  'ron viejo de caldas': 730,
  'salchicha perro grande': 21,
  'salchicha perro pequeno': 21,
  'salsa bbq': 90,
  'salsa de tomate': 90,
  'salsa pina aderezos d p x 1 kg': 90,
  sirope: 180,
  soda: 180,
  'soda bretana': 180,
  'tappan coctel': 365,
  'tequila coctel': 730,
  'tequila olmeca': 730,
  tomate: 7,
  'tostada integral': 30,
  'triple sec savors': 730,
  'vaso desechable': null,
  'vino tinto': 365,
  'vodka coctel': 730,
  'vodka smirnoff tamarindo': 730,
  'whisky old parr': 730,
  'whisky old parr porcion': 730,
  'whisky para coctel': 730,
};

export function defaultShelfLifeDays(
  name: string,
  categoryName?: string | null,
): number | null {
  const key = normalizeSearch(name);
  if (Object.prototype.hasOwnProperty.call(SHELF_LIFE_BY_NAME, key)) {
    return SHELF_LIFE_BY_NAME[key];
  }
  const family = liquorFamilyForName(name);
  if (family) return family.key === 'vino-tinto' ? 365 : 730;
  const category = normalizeSearch(categoryName ?? '');
  if (category.includes('licor')) return 730;
  if (category.includes('bebida')) return 180;
  if (category.includes('vario')) return null;
  if (/\b(pan|leche|huevo|jamon|salchicha|lechuga|tomate|hierba)\b/.test(key)) {
    return 7;
  }
  return 90;
}

export function expirySoonDays(shelfLifeDays: number | null | undefined): number {
  if (shelfLifeDays == null || shelfLifeDays <= 0) return 7;
  if (shelfLifeDays <= 7) return 2;
  if (shelfLifeDays <= 30) return 5;
  if (shelfLifeDays <= 180) return 14;
  return 30;
}

export function expiryDateFromShelfLife(
  shelfLifeDays: number | null | undefined,
  fromDay = bogotaTodayKey(),
): string | null {
  if (shelfLifeDays == null || shelfLifeDays <= 0) return null;
  return addDaysKey(fromDay, shelfLifeDays);
}
