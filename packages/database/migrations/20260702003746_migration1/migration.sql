-- CreateEnum
CREATE TYPE "ModelProvider" AS ENUM ('OPENAI', 'ANTHROPIC', 'MISTRAL', 'LOCAL');

-- CreateEnum
CREATE TYPE "ExecutionEventType" AS ENUM ('AGENT_HOP', 'LLM_GENERATION', 'TOOL_EXECUTION');

-- CreateTable
CREATE TABLE "AgentConfig" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider" "ModelProvider" NOT NULL DEFAULT 'OPENAI',
    "model" TEXT NOT NULL,
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.2,
    "maxTokens" INTEGER NOT NULL DEFAULT 4096,
    "allowedTools" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrchestrationLine" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sourceAgentId" TEXT NOT NULL,
    "targetAgentId" TEXT NOT NULL,
    "conditionRule" JSONB NOT NULL,
    "isLoopClosing" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "OrchestrationLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExecutionAuditLog" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "isSuccess" BOOLEAN NOT NULL,
    "error" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CentralDataLedger" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "eventType" "ExecutionEventType" NOT NULL,
    "inputPayload" JSONB NOT NULL,
    "outputPayload" JSONB NOT NULL,
    "modelName" TEXT,
    "promptTokens" INTEGER DEFAULT 0,
    "compTokens" INTEGER DEFAULT 0,
    "totalTokens" INTEGER DEFAULT 0,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CentralDataLedger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentConfig_name_key" ON "AgentConfig"("name");

-- CreateIndex
CREATE UNIQUE INDEX "OrchestrationLine_sourceAgentId_targetAgentId_name_key" ON "OrchestrationLine"("sourceAgentId", "targetAgentId", "name");

-- CreateIndex
CREATE INDEX "CentralDataLedger_sessionId_idx" ON "CentralDataLedger"("sessionId");

-- CreateIndex
CREATE INDEX "CentralDataLedger_agentId_idx" ON "CentralDataLedger"("agentId");

-- AddForeignKey
ALTER TABLE "OrchestrationLine" ADD CONSTRAINT "OrchestrationLine_sourceAgentId_fkey" FOREIGN KEY ("sourceAgentId") REFERENCES "AgentConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrchestrationLine" ADD CONSTRAINT "OrchestrationLine_targetAgentId_fkey" FOREIGN KEY ("targetAgentId") REFERENCES "AgentConfig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
