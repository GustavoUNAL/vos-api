-- Límite de vida útil en días, editable por producto.
ALTER TABLE "inventory_items" ADD COLUMN "shelf_life_days" INTEGER;
