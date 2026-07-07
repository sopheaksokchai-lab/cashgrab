import { prisma, ModelProvider } from "@repo/database";
import { generateLlmResponse, LlmTurnRequest, NormalizedLlmResult } from "../orchestration/providers";
import { logSessionEvent } from "../logging/file-logger";
import { estimateOutputTokens, estimateTokensFromMessages } from "./token-estimator";
import { resolveProviderAccount } from "./provider-account-resolver";
import { parseRateLimitSignal } from "./rate-limit-parser";
import {
  createLlmQueueRecord,
  markLlmCallCompleted,
  markLlmCallFailed,
  markLlmCallRunning,
  markLlmCallWaiting,
} from "./llm-call-queue";

export interface GovernedLlmMeta {
  sessionId: string;
  workflowId?: string | null;
  lineId?: string | null;
  taskId?: string | null;
  branchKey?: string | null;
  agentId: string;
  providerAccountId?: string | null;
  priority?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function resetWindowStart() {
  return new Date(Date.now() - 60_000);
}

function retryAt(seconds?: number | null, resetAt?: Date | null) {
  if (resetAt && resetAt.getTime() > Date.now()) return resetAt;
  return new Date(Date.now() + Math.max(1, seconds ?? 30) * 1000);
}

async function waitForGovernorCapacity(callId: string, provider: ModelProvider, accountId: string | null, model: string, maxConcurrent?: number | null) {
  const limit = Math.max(1, maxConcurrent ?? 1);
  for (let i = 0; i < 240; i++) {
    const running = await (prisma as any).llmCallQueue.count({
      where: {
        status: "RUNNING",
        provider,
        model,
        providerAccountId: accountId,
        NOT: { id: callId },
      },
    });
    if (running < limit) return;
    const notBefore = new Date(Date.now() + 5_000);
    await markLlmCallWaiting(callId, notBefore, "Waiting for provider account concurrency capacity.");
    await sleep(5_000);
  }
}

async function waitForMinuteCapacity(callId: string, provider: ModelProvider, accountId: string | null, rpmLimit?: number | null) {
  if (!rpmLimit || rpmLimit < 1) return;
  const since = resetWindowStart();
  const recent = await (prisma as any).llmCallQueue.count({
    where: {
      provider,
      providerAccountId: accountId,
      startedAt: { gte: since },
      status: { in: ["RUNNING", "COMPLETED"] },
    },
  });
  if (recent < rpmLimit) return;
  const notBefore = new Date(since.getTime() + 65_000);
  await markLlmCallWaiting(callId, notBefore, "Waiting for provider account RPM window.");
  await sleep(Math.max(1_000, notBefore.getTime() - Date.now()));
}

export async function governedLlmResponse(req: LlmTurnRequest, meta: GovernedLlmMeta): Promise<NormalizedLlmResult> {
  const account = await resolveProviderAccount(req.provider, meta.providerAccountId);
  const estimatedInputTokens = estimateTokensFromMessages([{ content: req.systemInstruction }, ...req.messages]);
  const estimatedOutputTokens = estimateOutputTokens(req.maxTokens, req.maxCompletionTokens);
  const call = await createLlmQueueRecord(
    { ...meta, estimatedInputTokens, estimatedOutputTokens },
    req.provider,
    req.model,
    account
  );

  const maxRateDeferrals = Number(process.env.BOARDROOM_RATE_LIMIT_DEFERRALS ?? 24);
  let deferrals = 0;

  while (true) {
    await waitForGovernorCapacity(call.id, req.provider, account.id, req.model, account.maxConcurrent);
    await waitForMinuteCapacity(call.id, req.provider, account.id, account.rpmLimit);
    await markLlmCallRunning(call.id);

    try {
      const result = await generateLlmResponse({ ...req, providerAccount: account.id ? account : undefined });
      await markLlmCallCompleted(call.id, result.promptTokens, result.completionTokens);
      return result;
    } catch (error: any) {
      const signal = parseRateLimitSignal(error);
      if (signal.isRateLimited && deferrals < maxRateDeferrals) {
        deferrals++;
        const notBefore = retryAt(signal.retryAfterSeconds, signal.resetAt);
        await (prisma as any).providerLimitEvent.create({
          data: {
            provider: req.provider,
            providerAccountId: account.id,
            model: req.model,
            statusCode: signal.statusCode ?? null,
            retryAfterSeconds: signal.retryAfterSeconds ?? null,
            resetAt: signal.resetAt ?? null,
            remainingRequests: signal.remainingRequests ?? null,
            remainingTokens: signal.remainingTokens ?? null,
            rawError: { message: error?.message ?? String(error) } as any,
          },
        }).catch(() => undefined);
        await markLlmCallWaiting(call.id, notBefore, "Provider rate limit. Waiting until provider reset window.");
        await logSessionEvent(meta.sessionId, "LLM_RATE_LIMIT_WAIT", {
          agentId: meta.agentId,
          provider: req.provider,
          model: req.model,
          providerAccountId: account.id,
          retryAt: notBefore.toISOString(),
          deferrals,
        });
        await sleep(Math.max(1_000, notBefore.getTime() - Date.now()));
        continue;
      }

      await markLlmCallFailed(call.id, error?.message ?? String(error));
      throw error;
    }
  }
}
