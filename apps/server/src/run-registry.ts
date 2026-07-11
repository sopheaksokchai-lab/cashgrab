import { randomUUID } from "node:crypto";
import { WorkflowRunner, clearSessionCancellation, logSessionEvent, writeSessionSummary } from "@repo/core";
import { prisma, ExecutionEventType } from "@repo/database";

export const activeRuns = new Map<string, Promise<unknown>>();
const activeRunMeta = new Map<string, {
  sessionId: string;
  mode: "workflow" | "direct";
  agent?: string;
  workflowId?: string | null;
  triggerId?: string | null;
  runMode?: string;
  startedAt: string;
}>();

export interface LaunchRunOptions {
  sessionId?: string;
  message: string;
  mode?: "workflow" | "direct";
  agent?: string;
  workflowId?: string;
  entryNodeId?: string;
  runtimeMemoryOverride?: Record<string, any>;
  triggerId?: string | null;
  runMode?: string;
}

export interface ResumeRunOptions {
  sessionId: string;
  workflowId?: string | null;
  reason?: string;
}

export function isSessionRunning(sessionId: string) {
  return activeRuns.has(sessionId);
}

export function activeRunCount() {
  return activeRuns.size;
}

export function activeRunSessions() {
  return Array.from(activeRunMeta.values());
}

export function resolveActiveSessionId(input: string) {
  const value = String(input || "").trim();
  if (!value) return "";
  if (activeRuns.has(value)) return value;
  const matches = Array.from(activeRuns.keys()).filter((sessionId) => sessionId.startsWith(value));
  return matches.length === 1 ? matches[0] : value;
}

export function launchRun(options: LaunchRunOptions) {
  const sessionId = options.sessionId || randomUUID();
  const mode = options.mode || "workflow";
  const runner = new WorkflowRunner(sessionId);
  clearSessionCancellation(sessionId);

  logSessionEvent(sessionId, "SESSION_ACCEPTED", {
    mode,
    runMode: options.runMode ?? mode,
    agent: options.agent ?? null,
    workflowId: options.workflowId ?? null,
    entryNodeId: options.entryNodeId ?? null,
    runtimeMemory: options.runtimeMemoryOverride
      ? {
          source: options.runtimeMemoryOverride.source ?? null,
          fileName: options.runtimeMemoryOverride.fileName ?? null,
          fields: options.runtimeMemoryOverride.fields ?? null,
          mergeMode: options.runtimeMemoryOverride.mergeMode ?? null,
        }
      : null,
    triggerId: options.triggerId ?? null,
  });

  const run =
    mode === "direct"
      ? runner.runDirectTurn(options.agent ?? "support-agent", options.message)
      : runner.runWorkflow(options.message, options.agent ?? "router-agent", options.workflowId, {
          entryNodeId: options.entryNodeId,
          runtimeMemoryOverride: options.runtimeMemoryOverride,
        });

  const tracked = run
    .catch(async (error: any) => {
      console.error(`[Boardroom] Session ${sessionId} run failed:`, error?.message ?? error);
      await logSessionEvent(sessionId, "SESSION_FAILED", {
        error: error?.message ?? "Unknown runner failure",
        triggerId: options.triggerId ?? null,
      });
      await writeSessionSummary(sessionId, {
        status: "failed",
        mode,
        workflowId: options.workflowId ?? null,
        entryAgent: options.agent,
        error: error?.message ?? "Unknown runner failure",
      });
      await prisma.centralDataLedger
        .create({
          data: {
            sessionId,
            workflowId: options.workflowId ?? null,
            agentId: "workflow-runner",
            eventType: ExecutionEventType.TOOL_EXECUTION,
            inputPayload: { invokedTool: "workflow_runner", triggerId: options.triggerId ?? null } as any,
            outputPayload: { error: error?.message ?? "Unknown runner failure", success: false } as any,
          },
        })
        .catch(() => undefined);
    })
    .finally(() => {
      activeRuns.delete(sessionId);
      activeRunMeta.delete(sessionId);
      clearSessionCancellation(sessionId);
    });

  activeRuns.set(sessionId, tracked);
  activeRunMeta.set(sessionId, {
    sessionId,
    mode,
    agent: options.agent,
    workflowId: options.workflowId ?? null,
    triggerId: options.triggerId ?? null,
    runMode: options.runMode ?? mode,
    startedAt: new Date().toISOString(),
  });
  return { sessionId, status: "running", mode, workflowId: options.workflowId ?? null, triggerId: options.triggerId ?? null };
}

export function launchResumeRun(options: ResumeRunOptions) {
  const sessionId = options.sessionId;
  if (!sessionId) throw new Error("sessionId is required.");
  if (activeRuns.has(sessionId)) throw new Error("Session is already running.");

  const runner = new WorkflowRunner(sessionId);
  clearSessionCancellation(sessionId);

  logSessionEvent(sessionId, "SESSION_RESUME_ACCEPTED", {
    workflowId: options.workflowId ?? null,
    reason: options.reason ?? "human_response",
  });

  const run = runner.resumeWorkflow(options.workflowId ?? undefined);
  const tracked = run
    .catch(async (error: any) => {
      console.error(`[Boardroom] Session ${sessionId} resume failed:`, error?.message ?? error);
      await logSessionEvent(sessionId, "SESSION_RESUME_FAILED", {
        error: error?.message ?? "Unknown runner failure",
        reason: options.reason ?? "human_response",
      });
      await writeSessionSummary(sessionId, {
        status: "failed",
        mode: "workflow-resume",
        workflowId: options.workflowId ?? null,
        error: error?.message ?? "Unknown runner failure",
      });
      await prisma.centralDataLedger
        .create({
          data: {
            sessionId,
            workflowId: options.workflowId ?? null,
            agentId: "workflow-runner",
            eventType: ExecutionEventType.TOOL_EXECUTION,
            inputPayload: { invokedTool: "workflow_resume", reason: options.reason ?? "human_response" } as any,
            outputPayload: { error: error?.message ?? "Unknown runner failure", success: false } as any,
          },
        })
        .catch(() => undefined);
    })
    .finally(() => {
      activeRuns.delete(sessionId);
      activeRunMeta.delete(sessionId);
      clearSessionCancellation(sessionId);
    });

  activeRuns.set(sessionId, tracked);
  activeRunMeta.set(sessionId, {
    sessionId,
    mode: "workflow",
    workflowId: options.workflowId ?? null,
    runMode: "workflow-resume",
    startedAt: new Date().toISOString(),
  });

  return { sessionId, status: "running", mode: "workflow", workflowId: options.workflowId ?? null, resumed: true };
}
