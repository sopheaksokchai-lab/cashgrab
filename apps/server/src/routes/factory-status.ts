import { Router } from "express";
import { activeRunCount } from "../run-registry";
import { prisma } from "@repo/database";

export const factoryStatusRouter = Router();

factoryStatusRouter.get("/", async (_req, res) => {
  const [queuedCalls, waitingCalls, runningCalls, activeLeases, enabledTriggers, recentLimits] = await Promise.all([
    (prisma as any).llmCallQueue.count({ where: { status: "QUEUED" } }).catch(() => 0),
    (prisma as any).llmCallQueue.count({ where: { status: "WAITING_FOR_PROVIDER_CAPACITY" } }).catch(() => 0),
    (prisma as any).llmCallQueue.count({ where: { status: "RUNNING" } }).catch(() => 0),
    (prisma as any).agentRuntimeLease.count({ where: { status: "ACTIVE" } }).catch(() => 0),
    (prisma as any).workflowTrigger.count({ where: { status: "ENABLED" } }).catch(() => 0),
    (prisma as any).providerLimitEvent.findMany({ orderBy: { createdAt: "desc" }, take: 10 }).catch(() => []),
  ]);

  res.json({
    activeRuns: activeRunCount(),
    activeLeases,
    enabledTriggers,
    llmQueue: {
      queued: queuedCalls,
      waitingForProviderCapacity: waitingCalls,
      running: runningCalls,
    },
    recentLimits,
  });
});
