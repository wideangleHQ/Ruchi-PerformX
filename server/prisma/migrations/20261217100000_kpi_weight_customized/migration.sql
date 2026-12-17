-- Additive. No row is deleted and no weight is rewritten.
ALTER TABLE "kpis" ADD COLUMN IF NOT EXISTS "weight_customized" BOOLEAN NOT NULL DEFAULT false;

-- A person whose active individual KPIs carry different weights was weighted on
-- purpose by somebody, so that set is kept as it stands and treated as
-- customized. Sets with equal weights stay system managed and are re-split the
-- next time a KPI is added or removed.
UPDATE "kpis" SET "weight_customized" = true
WHERE "scope" = 'INDIVIDUAL'
  AND "status" IN ('PENDING_APPROVAL', 'PUBLISHED')
  AND "owner_user_id" IN (
    SELECT "owner_user_id" FROM "kpis"
    WHERE "scope" = 'INDIVIDUAL' AND "status" IN ('PENDING_APPROVAL', 'PUBLISHED')
    GROUP BY "owner_user_id"
    HAVING COUNT(DISTINCT "weight") > 1
  );
