-- Add GOOGLE to the ModelProvider enum
ALTER TYPE "ModelProvider" ADD VALUE IF NOT EXISTS 'GOOGLE';

-- Add per-agent system prompt (drives the LLM system message at runtime)
ALTER TABLE "AgentConfig" ADD COLUMN "systemPrompt" TEXT NOT NULL DEFAULT 'You are a helpful specialist agent inside the Boardroom workflow.';

-- Remove the unused audit table (CentralDataLedger is the single source of truth)
DROP TABLE IF EXISTS "ExecutionAuditLog";
