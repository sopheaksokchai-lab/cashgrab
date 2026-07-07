import { prisma } from "@repo/database";

export interface RuntimeLeaseInput {
  agentId: string;
  sessionId: string;
  workflowId?: string | null;
  taskId?: string | null;
  runMode?: string;
  priority?: number;
}

export async function acquireRuntimeLease(input: RuntimeLeaseInput) {
  return (prisma as any).agentRuntimeLease.create({
    data: {
      agentId: input.agentId,
      sessionId: input.sessionId,
      workflowId: input.workflowId ?? null,
      taskId: input.taskId ?? null,
      runMode: input.runMode ?? "workflow",
      priority: input.priority ?? 50,
      status: "ACTIVE",
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    },
  });
}

export async function releaseRuntimeLease(id?: string | null) {
  if (!id) return;
  await (prisma as any).agentRuntimeLease.update({
    where: { id },
    data: { status: "RELEASED", releasedAt: new Date() },
  }).catch(() => undefined);
}
