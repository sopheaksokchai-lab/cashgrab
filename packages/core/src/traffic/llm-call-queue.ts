import { prisma, ModelProvider } from "@repo/database";
import type { ResolvedProviderAccount } from "./provider-account-resolver";

export interface LlmQueueMeta {
  sessionId: string;
  workflowId?: string | null;
  taskId?: string | null;
  agentId: string;
  priority?: number;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
}

export async function createLlmQueueRecord(
  meta: LlmQueueMeta,
  provider: ModelProvider,
  model: string,
  account: ResolvedProviderAccount
) {
  return (prisma as any).llmCallQueue.create({
    data: {
      sessionId: meta.sessionId,
      workflowId: meta.workflowId ?? null,
      taskId: meta.taskId ?? null,
      agentId: meta.agentId,
      providerAccountId: account.id,
      provider,
      model,
      priority: meta.priority ?? 50,
      status: "QUEUED",
      estimatedInputTokens: meta.estimatedInputTokens ?? null,
      estimatedOutputTokens: meta.estimatedOutputTokens ?? null,
    },
  });
}

export async function markLlmCallRunning(id: string) {
  return (prisma as any).llmCallQueue.update({
    where: { id },
    data: { status: "RUNNING", attemptCount: { increment: 1 }, startedAt: new Date(), notBefore: null },
  });
}

export async function markLlmCallWaiting(id: string, notBefore: Date, reason: string) {
  return (prisma as any).llmCallQueue.update({
    where: { id },
    data: {
      status: "WAITING_FOR_PROVIDER_CAPACITY",
      notBefore,
      rateLimitDeferrals: { increment: 1 },
      errorMessage: reason,
    },
  });
}

export async function markLlmCallCompleted(id: string, promptTokens: number, completionTokens: number) {
  return (prisma as any).llmCallQueue.update({
    where: { id },
    data: {
      status: "COMPLETED",
      actualInputTokens: promptTokens,
      actualOutputTokens: completionTokens,
      completedAt: new Date(),
      errorMessage: null,
    },
  });
}

export async function markLlmCallFailed(id: string, errorMessage: string) {
  return (prisma as any).llmCallQueue.update({
    where: { id },
    data: { status: "FAILED", completedAt: new Date(), errorMessage },
  });
}
