ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "artifactOperation" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "artifactInputType" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "artifactSchema" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "artifactOutputFormats" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "artifactDedupeKeys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "artifactFileName" TEXT;
