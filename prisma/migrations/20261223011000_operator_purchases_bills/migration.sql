-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'PAID');

-- DropIndex: un insumo puede comprarse muchas veces
DROP INDEX IF EXISTS "purchase_lot_lines_inventory_item_id_key";

-- CreateIndex
CREATE INDEX "idx_purchase_lot_lines_inventory_item_id" ON "purchase_lot_lines"("inventory_item_id");

-- CreateTable
CREATE TABLE "suppliers" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "notes" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "suppliers_company_name_key" ON "suppliers"("company_id", "name");
CREATE INDEX "idx_suppliers_company_id" ON "suppliers"("company_id");

-- CreateTable
CREATE TABLE "bills" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "kind" "OperatingExpenseKind" NOT NULL,
    "vendor" TEXT,
    "supplier_id" TEXT,
    "amount_cop" DECIMAL(14,2) NOT NULL,
    "expense_month" DATE NOT NULL,
    "due_date" DATE,
    "paid_at" TIMESTAMPTZ(6),
    "payment_method" TEXT,
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "receipt_image_data_url" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bills_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "purchase_lots" ADD COLUMN "supplier_id" TEXT;
ALTER TABLE "purchase_lots" ADD COLUMN "payment_method" TEXT;
ALTER TABLE "purchase_lots" ADD COLUMN "payment_status" "PaymentStatus" NOT NULL DEFAULT 'PAID';
ALTER TABLE "purchase_lots" ADD COLUMN "paid_at" TIMESTAMPTZ(6);

-- Historical purchases already happened: mark them paid on the purchase date.
UPDATE "purchase_lots"
SET "paid_at" = "purchase_date"
WHERE "paid_at" IS NULL AND "payment_status" = 'PAID';

-- Seed suppliers from existing free-text names.
INSERT INTO "suppliers" ("id", "company_id", "name", "active", "created_at", "updated_at")
SELECT
    'sup_' || substr(md5(src.company_id || lower(src.name)), 1, 24),
    src.company_id,
    src.name,
    true,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM (
    SELECT DISTINCT ON (company_id, lower(trim(supplier)))
        company_id,
        trim(supplier) AS name
    FROM "purchase_lots"
    WHERE supplier IS NOT NULL AND trim(supplier) <> ''
    ORDER BY company_id, lower(trim(supplier)), trim(supplier)
) AS src
ON CONFLICT DO NOTHING;

UPDATE "purchase_lots" AS lot
SET "supplier_id" = sup.id
FROM "suppliers" AS sup
WHERE lot.company_id = sup.company_id
  AND lot.supplier IS NOT NULL
  AND lower(trim(lot.supplier)) = lower(sup.name)
  AND lot.supplier_id IS NULL;

-- CreateIndex
CREATE INDEX "idx_purchase_lots_supplier_id" ON "purchase_lots"("supplier_id");
CREATE INDEX "idx_purchase_lots_company_payment_status" ON "purchase_lots"("company_id", "payment_status");
CREATE INDEX "idx_bills_company_id" ON "bills"("company_id");
CREATE INDEX "idx_bills_company_month" ON "bills"("company_id", "expense_month");
CREATE INDEX "idx_bills_company_payment_status" ON "bills"("company_id", "payment_status");
CREATE INDEX "idx_bills_supplier_id" ON "bills"("supplier_id");

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "purchase_lots" ADD CONSTRAINT "purchase_lots_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bills" ADD CONSTRAINT "bills_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bills" ADD CONSTRAINT "bills_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
