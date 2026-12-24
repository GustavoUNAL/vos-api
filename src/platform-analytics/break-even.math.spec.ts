import {
  canAccessFinancialPlan,
  ceilUnits,
  isLaborCostName,
  lastCompleteMonthKey,
} from './break-even.math';

describe('break-even math', () => {
  it('separa la mano de obra del turno del costo variable', () => {
    expect(isLaborCostName('Mano de obra operador 5 min')).toBe(true);
    expect(isLaborCostName('Energía microondas 30 s')).toBe(false);
  });

  it('redondea hacia arriba las unidades para cubrir un costo', () => {
    expect(ceilUnits(50028, 7396)).toBe(7);
    expect(ceilUnits(0, 7396)).toBe(0);
    expect(ceilUnits(1000, 0)).toBe(0);
  });

  it('toma el mes cerrado anterior', () => {
    expect(lastCompleteMonthKey('2026-12-23')).toBe('2026-11');
    expect(lastCompleteMonthKey('2026-01-05')).toBe('2025-12');
  });

  it('deja el plan financiero a dueños y administración', () => {
    expect(canAccessFinancialPlan('owner')).toBe(true);
    expect(canAccessFinancialPlan('admin')).toBe(true);
    expect(canAccessFinancialPlan('platform-support')).toBe(true);
    expect(canAccessFinancialPlan('crew')).toBe(false);
    expect(canAccessFinancialPlan('manager')).toBe(false);
  });
});
