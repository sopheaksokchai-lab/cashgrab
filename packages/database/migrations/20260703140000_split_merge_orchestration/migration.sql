-- Split/merge orchestration support.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'OrchestrationLineType') THEN
    CREATE TYPE "OrchestrationLineType" AS ENUM ('NORMAL', 'SPLIT', 'MERGE', 'RETRY', 'FALLBACK');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayloadMode') THEN
    CREATE TYPE "PayloadMode" AS ENUM ('FULL_OUTPUT', 'SELECT_PATH', 'TEMPLATE');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'MergeStrategy') THEN
    CREATE TYPE "MergeStrategy" AS ENUM ('WAIT_FOR_ALL', 'WAIT_FOR_ANY', 'WAIT_FOR_N');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'WorkflowTaskStatus') THEN
    CREATE TYPE "WorkflowTaskStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'WorkflowMergeGateStatus') THEN
    CREATE TYPE "WorkflowMergeGateStatus" AS ENUM ('WAITING', 'READY', 'COMPLETED', 'FAILED');
  END IF;
END $$;

ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "lineType" "OrchestrationLineType" NOT NULL DEFAULT 'NORMAL';
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "payloadMode" "PayloadMode" NOT NULL DEFAULT 'FULL_OUTPUT';
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "payloadSelector" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "payloadTemplate" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "splitGroup" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "mergeGroup" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "mergeStrategy" "MergeStrategy";
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "requiredCount" INTEGER;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "retryLimit" INTEGER;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "retryPrompt" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "fallbackOrder" INTEGER;

ALTER TABLE "CentralDataLedger" ADD COLUMN IF NOT EXISTS "workflowId" TEXT;
ALTER TABLE "CentralDataLedger" ADD COLUMN IF NOT EXISTS "lineId" TEXT;
ALTER TABLE "CentralDataLedger" ADD COLUMN IF NOT EXISTS "taskId" TEXT;
ALTER TABLE "CentralDataLedger" ADD COLUMN IF NOT EXISTS "branchKey" TEXT;

CREATE TABLE IF NOT EXISTS "WorkflowTask" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "workflowId" TEXT,
  "agentId" TEXT NOT NULL,
  "lineId" TEXT,
  "parentTaskId" TEXT,
  "branchKey" TEXT,
  "splitGroup" TEXT,
  "mergeGroup" TEXT,
  "status" "WorkflowTaskStatus" NOT NULL DEFAULT 'PENDING',
  "inputPayload" JSONB NOT NULL,
  "outputPayload" JSONB,
  "errorMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "WorkflowTask_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "WorkflowMergeGate" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "workflowId" TEXT,
  "mergeGroup" TEXT NOT NULL,
  "targetAgentId" TEXT NOT NULL,
  "strategy" "MergeStrategy" NOT NULL DEFAULT 'WAIT_FOR_ALL',
  "requiredCount" INTEGER,
  "status" "WorkflowMergeGateStatus" NOT NULL DEFAULT 'WAITING',
  "inputPayload" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkflowMergeGate_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "OrchestrationLine_lineType_idx" ON "OrchestrationLine"("lineType");
CREATE INDEX IF NOT EXISTS "OrchestrationLine_splitGroup_idx" ON "OrchestrationLine"("splitGroup");
CREATE INDEX IF NOT EXISTS "OrchestrationLine_mergeGroup_idx" ON "OrchestrationLine"("mergeGroup");
CREATE INDEX IF NOT EXISTS "CentralDataLedger_workflowId_idx" ON "CentralDataLedger"("workflowId");
CREATE INDEX IF NOT EXISTS "CentralDataLedger_taskId_idx" ON "CentralDataLedger"("taskId");
CREATE INDEX IF NOT EXISTS "CentralDataLedger_branchKey_idx" ON "CentralDataLedger"("branchKey");
CREATE INDEX IF NOT EXISTS "WorkflowTask_sessionId_idx" ON "WorkflowTask"("sessionId");
CREATE INDEX IF NOT EXISTS "WorkflowTask_workflowId_idx" ON "WorkflowTask"("workflowId");
CREATE INDEX IF NOT EXISTS "WorkflowTask_agentId_idx" ON "WorkflowTask"("agentId");
CREATE INDEX IF NOT EXISTS "WorkflowTask_lineId_idx" ON "WorkflowTask"("lineId");
CREATE INDEX IF NOT EXISTS "WorkflowTask_parentTaskId_idx" ON "WorkflowTask"("parentTaskId");
CREATE INDEX IF NOT EXISTS "WorkflowTask_branchKey_idx" ON "WorkflowTask"("branchKey");
CREATE INDEX IF NOT EXISTS "WorkflowTask_splitGroup_idx" ON "WorkflowTask"("splitGroup");
CREATE INDEX IF NOT EXISTS "WorkflowTask_mergeGroup_idx" ON "WorkflowTask"("mergeGroup");
CREATE INDEX IF NOT EXISTS "WorkflowTask_status_idx" ON "WorkflowTask"("status");
CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowMergeGate_sessionId_mergeGroup_targetAgentId_key" ON "WorkflowMergeGate"("sessionId", "mergeGroup", "targetAgentId");
CREATE INDEX IF NOT EXISTS "WorkflowMergeGate_sessionId_idx" ON "WorkflowMergeGate"("sessionId");
CREATE INDEX IF NOT EXISTS "WorkflowMergeGate_workflowId_idx" ON "WorkflowMergeGate"("workflowId");
CREATE INDEX IF NOT EXISTS "WorkflowMergeGate_mergeGroup_idx" ON "WorkflowMergeGate"("mergeGroup");
CREATE INDEX IF NOT EXISTS "WorkflowMergeGate_targetAgentId_idx" ON "WorkflowMergeGate"("targetAgentId");
CREATE INDEX IF NOT EXISTS "WorkflowMergeGate_status_idx" ON "WorkflowMergeGate"("status");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkflowTask_workflowId_fkey') THEN
    ALTER TABLE "WorkflowTask" ADD CONSTRAINT "WorkflowTask_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkflowTask_agentId_fkey') THEN
    ALTER TABLE "WorkflowTask" ADD CONSTRAINT "WorkflowTask_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "AgentConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkflowTask_lineId_fkey') THEN
    ALTER TABLE "WorkflowTask" ADD CONSTRAINT "WorkflowTask_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "OrchestrationLine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkflowMergeGate_workflowId_fkey') THEN
    ALTER TABLE "WorkflowMergeGate" ADD CONSTRAINT "WorkflowMergeGate_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WorkflowMergeGate_targetAgentId_fkey') THEN
    ALTER TABLE "WorkflowMergeGate" ADD CONSTRAINT "WorkflowMergeGate_targetAgentId_fkey" FOREIGN KEY ("targetAgentId") REFERENCES "AgentConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
