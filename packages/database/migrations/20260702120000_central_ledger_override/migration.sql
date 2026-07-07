-- Keep migration history aligned with the current development database.
ALTER TABLE "CentralDataLedger"
ADD COLUMN IF NOT EXISTS "isOverride" BOOLEAN NOT NULL DEFAULT false;
