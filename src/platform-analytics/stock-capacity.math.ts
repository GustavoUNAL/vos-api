export function unitsFromStock(stock: number, needPerUnit: number): number {
  if (!(needPerUnit > 0) || !(stock > 0)) return 0;
  return Math.floor((stock + 1e-9) / needPerUnit);
}

export function isHotDogProductName(name: string): boolean {
  const normalized = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  return /\b(hot\s*dogs?|perros?)\b/.test(normalized);
}
