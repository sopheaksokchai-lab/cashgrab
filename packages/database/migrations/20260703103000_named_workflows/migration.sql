-- CreateEnum
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'WorkflowMode') THEN
        CREATE TYPE "WorkflowMode" AS ENUM ('JOB', 'FACTORY');
    END IF;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "Workflow" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "mode" "WorkflowMode" NOT NULL DEFAULT 'JOB',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Workflow_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "OrchestrationLine" ADD COLUMN IF NOT EXISTS "workflowId" TEXT;

-- DropIndex
DROP INDEX IF EXISTS "OrchestrationLine_sourceAgentId_targetAgentId_name_key";

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Workflow_name_key" ON "Workflow"("name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OrchestrationLine_workflowId_idx" ON "OrchestrationLine"("workflowId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "OrchestrationLine_workflowId_sourceAgentId_targetAgentId_name_key" ON "OrchestrationLine"("workflowId", "sourceAgentId", "targetAgentId", "name");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'OrchestrationLine_workflowId_fkey'
    ) THEN
        ALTER TABLE "OrchestrationLine"
        ADD CONSTRAINT "OrchestrationLine_workflowId_fkey"
        FOREIGN KEY ("workflowId")
        REFERENCES "Workflow"("id")
        ON DELETE SET NULL
        ON UPDATE CASCADE;
    END IF;
END $$;
