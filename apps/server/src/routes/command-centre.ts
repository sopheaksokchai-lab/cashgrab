import { Router } from "express";
import { prisma } from "@repo/database";
import { GodModeOrchestrator } from "@repo/core";
import { activeRunSessions, resolveActiveSessionId } from "../run-registry";

export const commandCentreRouter = Router();

/**
 * PEEK: Returns the payload currently "in transition" for a session —
 * the literal data frozen between agents right now.
 */
commandCentreRouter.get("/peek/:sessionId", async (req, res) => {
  const sessionId = resolveActiveSessionId(req.params.sessionId);
  const latestLog = await prisma.centralDataLedger.findFirst({
    where: { sessionId },
    orderBy: { timestamp: "desc" },
  });

  return res.json({ sessionId, currentTransitionData: latestLog?.outputPayload ?? null });
});

commandCentreRouter.get("/active-sessions", async (_req, res) => {
  return res.json({ sessions: activeRunSessions() });
});

/**
 * KILL SWITCH: Aborts the in-flight LLM call for a session.
 * Note: only works while the orchestrator runs in this same process —
 * the signal registry is in-memory (see packages/core/src/orchestration/signals.ts).
 */
commandCentreRouter.post("/kill/:sessionId", async (req, res) => {
  const requestedSessionId = req.params.sessionId;
  const sessionId = resolveActiveSessionId(requestedSessionId);
  const activeSession = activeRunSessions().find((session) => session.sessionId === sessionId);
  const godMode = new GodModeOrchestrator(sessionId);
  const signalKilled = await godMode.cancelActiveSession();
  const wasKilled = signalKilled || Boolean(activeSession);

  return res.json({
    requestedSessionId,
    sessionId,
    killed: wasKilled,
    signalKilled,
    activeRunFound: Boolean(activeSession),
    message: signalKilled
      ? "Active execution aborted."
      : activeSession
        ? "Cancellation requested. Runner will stop before the next task if no LLM call is active right now."
      : "No active execution found for this session.",
  });
});

/**
 * FORCE HOP: Manually pushes transition data from one agent to another,
 * bypassing orchestration line validation entirely. Logged to the ledger.
 */
commandCentreRouter.post("/force-hop/:sessionId", async (req, res) => {
  const { fromAgentId, toAgentId, transitionData } = req.body ?? {};

  if (!fromAgentId || !toAgentId) {
    return res.status(400).json({ error: "fromAgentId and toAgentId are required." });
  }

  const godMode = new GodModeOrchestrator(req.params.sessionId);
  const result = await godMode.executeAgentHop(fromAgentId, toAgentId, transitionData ?? {});

  return res.json({ forced: true, transitionData: result });
});
