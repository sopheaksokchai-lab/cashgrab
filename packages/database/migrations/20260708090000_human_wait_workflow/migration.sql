DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_enum
    WHERE enumlabel = 'HUMAN_WAIT'
      AND enumtypid = '"OrchestrationLineType"'::regtype
  ) THEN
    ALTER TYPE "OrchestrationLineType" ADD VALUE 'HUMAN_WAIT';
  END IF;
END $$;

ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "humanAssigneeId" TEXT;
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "humanInstructions" TEXT;

ALTER TABLE "HumanTask" ADD COLUMN IF NOT EXISTS "workflowLineId" TEXT;
ALTER TABLE "HumanTask" ADD COLUMN IF NOT EXISTS "parentWorkflowTaskId" TEXT;
ALTER TABLE "HumanTask" ADD COLUMN IF NOT EXISTS "targetAgentId" TEXT;
ALTER TABLE "HumanTask" ADD COLUMN IF NOT EXISTS "actionType" TEXT NOT NULL DEFAULT 'RESPOND_OR_APPROVE';
ALTER TABLE "HumanTask" ADD COLUMN IF NOT EXISTS "inputPayload" JSONB;
ALTER TABLE "HumanTask" ADD COLUMN IF NOT EXISTS "responsePayload" JSONB;

CREATE INDEX IF NOT EXISTS "HumanTask_workflowLineId_idx" ON "HumanTask"("workflowLineId");
CREATE INDEX IF NOT EXISTS "HumanTask_parentWorkflowTaskId_idx" ON "HumanTask"("parentWorkflowTaskId");
CREATE INDEX IF NOT EXISTS "HumanTask_targetAgentId_idx" ON "HumanTask"("targetAgentId");
