// packages/core/src/index.ts — public surface of @repo/core

// Orchestration
export { MultiAgentOrchestrator } from "./orchestration/runtime";
export type { AgentProfile } from "./orchestration/runtime";
export { GodModeOrchestrator } from "./orchestration/godmode";
export { LineManager } from "./orchestration/line-manager";
export type { WorkflowEdge, StepResult } from "./orchestration/line-manager";
export { RuleEngine } from "./orchestration/rule-engine";
export { generateLlmResponse } from "./orchestration/providers";
export type { LlmTurnRequest, NormalizedLlmResult } from "./orchestration/providers";
export { WorkflowRunner, extractPayload } from "./orchestration/workflow-runner";
export type { WorkflowRunResult } from "./orchestration/workflow-runner";
export type { OrchestrationPayload, RuleCondition } from "./orchestration/rule-engine";
export { acquireRuntimeLease, releaseRuntimeLease } from "./orchestration/runtime-lease";
export { assertSessionNotCancelled, clearSessionCancellation, isSessionCancellationRequested, requestSessionCancellation } from "./orchestration/signals";
export { governedLlmResponse } from "./traffic/llm-governor";
export { resolveProviderAccount } from "./traffic/provider-account-resolver";
export { nextRandomIntervalRun } from "./triggers/random-interval";
export { sendTelegramMessage } from "./triggers/telegram-send";
export { isTelegramUpdateAllowed, renderTelegramPrompt, telegramChatId, telegramMessageText } from "./triggers/telegram-trigger";
export { renderWebhookPrompt, verifyWebhookSecret } from "./triggers/webhook-trigger";
export { entryAgentNameForTrigger, workflowTriggerById } from "./triggers/trigger-manager";
export { startIntervalScheduler } from "./triggers/scheduler";

// Data
export { accumulateSessionHistory } from "./data/session";
export type { ChatMessage } from "./data/session";
export { collectSessionFields } from "./data/session-field-collector";
export type { SessionFieldCollectorConfig } from "./data/session-field-collector";

// Agents
export { BaseAgent } from "./agents/base-agent";
export { AgentFactory } from "./agents/factory";

// Logging
export { APP_RUN_ID, DEFAULT_LOG_ROOT, logAppEvent, logRoot, logSessionEvent, sessionLogDir, sessionOutputsDir, writeLlmExchangeLog, writeSessionSummary, writeTaskOutputFile } from "./logging/file-logger";
export { DEFAULT_OPENAI_MAX_TOOL_ROUNDS, defaultReportOutputDir, getAppSetting, getOpenAiMaxToolRounds, getReportOutputDir, normalizeOpenAiMaxToolRounds, setAppSetting, setOpenAiMaxToolRounds, setReportOutputDir } from "./settings/app-settings";
export { exportFinalReport } from "./reports/final-report-exporter";
export { saveSessionArtifact } from "./artifacts/artifact-runtime";
export type { SavedArtifact, SaveArtifactInput } from "./artifacts/artifact-runtime";
export { BOARDROOM_TOOLS, boardroomToolById, selectedBoardroomTools, toOpenAiToolSchemas } from "./tools/tool-registry";
export { executeBoardroomTool } from "./tools/tool-executor";
export type { ToolExecutionContext, ToolExecutionResult } from "./tools/tool-executor";
