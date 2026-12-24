-- Tamaño de botella en ml para licores y bebidas embotelladas.
ALTER TABLE "inventory_items" ADD COLUMN "bottle_ml" INTEGER;

UPDATE "inventory_items" SET "bottle_ml" = 375 WHERE "name" IN ('Aguardiente Nariño', 'Aguardiente Nariño botella', 'Aguardiente Nariño / Amarillo (shot)', 'Aguardiente Amarillo');
UPDATE "inventory_items" SET "bottle_ml" = 1000 WHERE "name" IN ('Vino tinto', 'Tequila Olmeca', 'Tequila (cóctel)', 'Beefeater');
UPDATE "inventory_items" SET "bottle_ml" = 700 WHERE "name" IN ('Licor de hierbas Heretic', 'Licor artesanal (cóctel)', 'Duggans Dew');
UPDATE "inventory_items" SET "bottle_ml" = 750 WHERE "name" IN (
  'Ginebra Gordon''s',
  'Ginebra Gordon''s (shot)',
  'Ginebra (cóctel)',
  'José Cuervo Especial Silver',
  'Ron Viejo de Caldas',
  'Ron (cóctel)',
  'Bacardi Carta Blanca',
  'Vodka Smirnoff Tamarindo',
  'Vodka (cóctel)',
  'Whisky Old Parr',
  'Whisky Old Parr (porción)',
  'Whisky para cóctel',
  'Campari',
  'Triple Sec Savors',
  'Brandy Domecq'
);
