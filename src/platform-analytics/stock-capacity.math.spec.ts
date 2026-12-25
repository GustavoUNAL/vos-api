import { isHotDogProductName, unitsFromStock } from './stock-capacity.math';

describe('stock capacity math', () => {
  it('calcula cuántas unidades alcanzan con el stock', () => {
    expect(unitsFromStock(6, 1)).toBe(6);
    expect(unitsFromStock(1, 0.015)).toBe(66);
    expect(unitsFromStock(0.75, 0.015)).toBe(50);
    expect(unitsFromStock(0, 1)).toBe(0);
    expect(unitsFromStock(4, 0)).toBe(0);
  });

  it('reconoce los productos de perro', () => {
    expect(isHotDogProductName('Hot dog grande')).toBe(true);
    expect(isHotDogProductName('Hot dog pequeño')).toBe(true);
    expect(isHotDogProductName('Hot Dog')).toBe(true);
    expect(isHotDogProductName('Hervido')).toBe(false);
    expect(isHotDogProductName('Café negro artesanal')).toBe(false);
  });
});
