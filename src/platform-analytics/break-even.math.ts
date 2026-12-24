export const BREAK_EVEN_SHIFT_HOURS = 6;
export const BREAK_EVEN_PROFIT_RATE = 0.3;
export const BREAK_EVEN_FALLBACK_OPEN_DAYS = 22;
export const BREAK_EVEN_FALLBACK_HOURLY_RATE = 8338;

const FINANCIAL_PLAN_ROLES = new Set(['owner', 'admin', 'platform-support']);

/** El plan financiero es de dueños y administración. Operadores no lo ven. */
export function canAccessFinancialPlan(role: string | null | undefined): boolean {
  return FINANCIAL_PLAN_ROLES.has((role ?? '').trim().toLowerCase());
}

export function isLaborCostName(name: string): boolean {
  return /mano de obra|operador/i.test(name.trim());
}

export function ceilUnits(amountCOP: number, contributionCOP: number): number {
  if (!(contributionCOP > 0) || !(amountCOP > 0)) return 0;
  return Math.ceil(amountCOP / contributionCOP);
}

export function lastCompleteMonthKey(todayKey: string): string {
  const [year, month] = todayKey.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 2, 1));
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function monthBoundsUtc(monthKey: string): { from: Date; to: Date } {
  const [year, month] = monthKey.split('-').map(Number);
  return {
    from: new Date(`${monthKey}-01T05:00:00.000Z`),
    to: new Date(Date.UTC(year, month, 1, 5, 0, 0)),
  };
}
