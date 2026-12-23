-- El electricista opera como empresa de servicios eléctricos, remodelación e instalaciones.
UPDATE "companies"
SET "business_type" = 'energy'
WHERE "id" = 'seed-el-electricista';

UPDATE "companies"
SET "business_type" = 'personal'
WHERE "id" = 'seed-main'
  AND ("business_type" IS NULL OR "business_type" IN ('legacy', 'personal'));
