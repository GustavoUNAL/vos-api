-- Main: relaciones, tracking de tiempo y acceso solo del dueño.

CREATE TABLE "personal_relations" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'otro',
    "phone" TEXT,
    "email" TEXT,
    "last_contact_on" DATE,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "personal_relations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "idx_personal_relations_company_updated" ON "personal_relations"("company_id", "updated_at");
ALTER TABLE "personal_relations" ADD CONSTRAINT "personal_relations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "personal_relations" ADD CONSTRAINT "personal_relations_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "personal_time_entries" (
    "id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "project_name" TEXT,
    "note" TEXT,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "ended_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "personal_time_entries_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "idx_personal_time_company_start" ON "personal_time_entries"("company_id", "started_at");
CREATE INDEX "idx_personal_time_open" ON "personal_time_entries"("company_id", "author_id", "ended_at");
ALTER TABLE "personal_time_entries" ADD CONSTRAINT "personal_time_entries_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "personal_time_entries" ADD CONSTRAINT "personal_time_entries_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

UPDATE "companies"
SET "business_type" = 'personal', "name" = 'Main', "status" = 'ACTIVE'
WHERE "id" = 'seed-main';

UPDATE "company_members"
SET "status" = 'SUSPENDED'
WHERE "company_id" = 'seed-main'
  AND "user_id" NOT IN (
    SELECT "id" FROM "users"
    WHERE lower("email") IN ('admin@vos.ai', 'gustavoarteaga0508@gmail.com')
  );
