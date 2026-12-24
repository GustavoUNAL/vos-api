-- Fecha de vencimiento en stock y en cada línea de compra.

ALTER TABLE "inventory_items" ADD COLUMN "expires_at" DATE;
CREATE INDEX "idx_inventory_items_company_expires" ON "inventory_items"("company_id", "expires_at");

ALTER TABLE "purchase_lot_lines" ADD COLUMN "expires_at" DATE;
