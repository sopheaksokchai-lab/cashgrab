import { Router } from "express";
import { prisma } from "@repo/database";

export const overviewRouter = Router();

const WORKFLOW_CONFIG_RE = /<!-- CASHGRAB_WORKFLOW_CONFIG\s*([\s\S]*?)\s*CASHGRAB_WORKFLOW_CONFIG -->/m;

function extractWorkflowConfig(description?: string | null) {
  const match = String(description ?? "").match(WORKFLOW_CONFIG_RE);
  if (!match) return {};
  try {
    const parsed = JSON.parse(match[1]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function stripWorkflowConfig(description?: string | null) {
  return String(description ?? "").replace(WORKFLOW_CONFIG_RE, "").trim();
}

function workflowResponse(workflow: any) {
  const config = extractWorkflowConfig(workflow.description);
  return {
    ...workflow,
    description: stripWorkflowConfig(workflow.description),
    workingDirectory: typeof config.workingDirectory === "string" ? config.workingDirectory : "",
  };
}

/**
 * AGENTS — the roster with computed status: an agent that produced a ledger
 * event in the last 20 seconds shows BUSY, otherwise IDLE.
 */
overviewRouter.get("/agents", async (_req, res) => {
  try {
    const agents = await prisma.agentConfig.findMany({ orderBy: { name: "asc" } });

    const recent = await prisma.centralDataLedger.groupBy({
      by: ["agentId"],
      _max: { timestamp: true },
    });
    const lastSeen = new Map(recent.map((r) => [r.agentId, r._max.timestamp]));
    const now = Date.now();

    res.json(
      agents.map((a) => {
        const seen = lastSeen.get(a.id);
        return {
          id: a.id,
          name: a.name,
          provider: a.provider,
          model: a.model,
          temperature: a.temperature,
          topP: (a as any).topP ?? null,
          frequencyPenalty: (a as any).frequencyPenalty ?? null,
          presencePenalty: (a as any).presencePenalty ?? null,
          logitBias: (a as any).logitBias ?? null,
          seed: (a as any).seed ?? null,
          maxTokens: a.maxTokens,
          maxCompletionTokens: (a as any).maxCompletionTokens ?? null,
          stopSequences: (a as any).stopSequences ?? [],
          choiceCount: (a as any).choiceCount ?? null,
          responseFormat: (a as any).responseFormat ?? null,
          modalities: (a as any).modalities ?? [],
          audio: (a as any).audio ?? null,
          stream: (a as any).stream ?? null,
          streamOptions: (a as any).streamOptions ?? null,
          logprobs: (a as any).logprobs ?? null,
          topLogprobs: (a as any).topLogprobs ?? null,
          toolChoice: (a as any).toolChoice ?? null,
          parallelToolCalls: (a as any).parallelToolCalls ?? null,
          reasoningEffort: (a as any).reasoningEffort ?? null,
          store: (a as any).store ?? null,
          metadata: (a as any).metadata ?? null,
          user: (a as any).user ?? null,
          serviceTier: (a as any).serviceTier ?? null,
          allowedTools: a.allowedTools,
          status: seen && now - seen.getTime() < 20_000 ? "BUSY" : "IDLE",
        };
      })
    );
  } catch (error: any) {
    console.error("Failed to load agents", error?.message ?? error);
    res.status(503).json({ error: "CashGrab database is not reachable.", agents: [] });
  }
});

/**
 * WORKFLOWS — named workflow blueprints available to the operator.
 */
overviewRouter.get("/workflows", async (_req, res) => {
  try {
    const workflows = await prisma.workflow.findMany({
      where: { isActive: true },
      orderBy: [{ name: "asc" }],
    });
    res.json(workflows.map(workflowResponse));
  } catch (error) {
    console.error("Failed to load workflows", error);
    res.json([]);
  }
});

/**
 * WORKFLOW — active orchestration lines with resolved agent names,
 * so the diagram can be drawn from real data.
 */
overviewRouter.get("/workflow", async (req, res) => {
  try {
    let workflowId = typeof req.query.workflowId === "string" ? req.query.workflowId : undefined;
    if (!workflowId) {
      const firstWorkflow = await prisma.workflow.findFirst({ where: { isActive: true }, orderBy: { name: "asc" } });
      workflowId = firstWorkflow?.id;
    }

    const nodes = await prisma.workflowNode.findMany({
      where: { isActive: true, ...(workflowId ? { workflowId } : {}) },
      orderBy: [{ positionY: "asc" }, { positionX: "asc" }, { name: "asc" }],
      include: {
        workflow: { select: { id: true, name: true, mode: true } },
        agent: { select: { id: true, name: true, provider: true, model: true } },
        humanAssignee: { select: { id: true, displayName: true, roleTitle: true, email: true } },
      },
    });

    const connections = await prisma.workflowConnection.findMany({
      where: { isActive: true, ...(workflowId ? { workflowId } : {}) },
      orderBy: [{ priority: "asc" }, { name: "asc" }],
      include: {
        sourceNode: { select: { id: true, key: true, name: true, nodeType: true } },
        targetNode: { select: { id: true, key: true, name: true, nodeType: true } },
      },
    });

    const lines = await prisma.orchestrationLine.findMany({
      where: { isActive: true, ...(workflowId ? { workflowId } : {}) },
      orderBy: { priority: "asc" },
      include: {
        workflow: { select: { id: true, name: true, mode: true } },
        sourceAgent: { select: { name: true } },
        targetAgent: { select: { name: true } },
      },
    });

    if (nodes.length || !lines.length) {
      res.json({
        model: "nodes",
        workflowId: workflowId ?? null,
        nodes: nodes.map((node) => ({
          id: node.id,
          key: node.key,
          name: node.name,
          nodeType: node.nodeType,
          workflowId: node.workflowId,
          workflowName: node.workflow?.name ?? null,
          agentId: node.agentId,
          agentName: node.agent?.name ?? null,
          provider: node.agent?.provider ?? null,
          model: node.agent?.model ?? null,
          humanAssigneeId: node.humanAssigneeId,
          humanName: node.humanAssignee?.displayName ?? null,
          humanRole: node.humanAssignee?.roleTitle ?? null,
          connectorId: node.connectorId,
          config: node.config ?? {},
          positionX: node.positionX,
          positionY: node.positionY,
          isEntry: node.isEntry,
          isActive: node.isActive,
        })),
        connections: connections.map((connection) => ({
          id: connection.id,
          name: connection.name,
          workflowId: connection.workflowId,
          sourceNodeId: connection.sourceNodeId,
          targetNodeId: connection.targetNodeId,
          from: connection.sourceNode.name,
          to: connection.targetNode.name,
          rule: connection.conditionRule,
          payloadMode: connection.payloadMode,
          payloadSelector: connection.payloadSelector,
          payloadTemplate: connection.payloadTemplate,
          config: connection.config ?? {},
          priority: connection.priority,
          isActive: connection.isActive,
          isLoopClosing: connection.isLoopClosing,
        })),
      });
      return;
    }

    res.json({
      model: "legacy-lines",
      workflowId: workflowId ?? null,
      lines: lines.map((l) => ({
        id: l.id,
        name: l.name,
        workflowId: l.workflowId,
        workflowName: l.workflow?.name ?? null,
        from: l.sourceAgent.name,
        to: l.targetAgent.name,
        rule: l.conditionRule,
        lineType: (l as any).lineType ?? "NORMAL",
        payloadMode: (l as any).payloadMode ?? "FULL_OUTPUT",
        payloadSelector: (l as any).payloadSelector ?? null,
        payloadTemplate: (l as any).payloadTemplate ?? null,
        splitGroup: (l as any).splitGroup ?? null,
        mergeGroup: (l as any).mergeGroup ?? null,
        mergeStrategy: (l as any).mergeStrategy ?? null,
        requiredCount: (l as any).requiredCount ?? null,
        retryLimit: (l as any).retryLimit ?? null,
        retryPrompt: (l as any).retryPrompt ?? null,
        fallbackOrder: (l as any).fallbackOrder ?? null,
        humanAssigneeId: (l as any).humanAssigneeId ?? null,
        humanInstructions: (l as any).humanInstructions ?? null,
        artifactOperation: (l as any).artifactOperation ?? null,
        artifactInputType: (l as any).artifactInputType ?? null,
        artifactSchema: (l as any).artifactSchema ?? null,
        artifactOutputFormats: (l as any).artifactOutputFormats ?? [],
        artifactDedupeKeys: (l as any).artifactDedupeKeys ?? [],
        artifactFileName: (l as any).artifactFileName ?? null,
        priority: l.priority,
        isActive: l.isActive,
        isLoopClosing: l.isLoopClosing,
      })),
    });
  } catch (error) {
    console.error("Failed to load workflow", error);
    res.json({ model: "legacy-lines", nodes: [], connections: [], lines: [] });
  }
});

/**
 * RUNS — latest ledger events flattened for the Recent Runs table.
 */
overviewRouter.get("/runs", async (_req, res) => {
  try {
    const events = await prisma.centralDataLedger.findMany({
      orderBy: { timestamp: "desc" },
      take: 25,
    });

    const agents = await prisma.agentConfig.findMany({ select: { id: true, name: true } });
    const nameById = new Map(agents.map((a) => [a.id, a.name]));

    res.json(
      events.map((e) => {
        const out: any = e.outputPayload ?? {};
        const inp: any = e.inputPayload ?? {};
        const snippet =
          typeof out?.content === "string" && out.content
            ? out.content.slice(0, 90)
            : out?.error
              ? `Error: ${out.error}`.slice(0, 90)
              : typeof inp?.userMessage === "string" && inp.userMessage
                ? `User: ${inp.userMessage}`.slice(0, 90)
                : String(out?.message ?? out?.status ?? "").slice(0, 90);
        const status =
          out?.error || String(out?.status || "").toLowerCase() === "failed"
            ? "FAILED"
            : e.eventType === "TOOL_EXECUTION" || e.eventType === "LLM_GENERATION"
              ? "COMPLETED"
              : out?.status ?? null;

        return {
          time: e.timestamp,
          sessionId: e.sessionId,
          workflowId: (e as any).workflowId ?? null,
          lineId: (e as any).lineId ?? null,
          taskId: (e as any).taskId ?? null,
          branchKey: (e as any).branchKey ?? null,
          agent: nameById.get(e.agentId) ?? e.agentId,
          eventType: e.eventType,
          isOverride: e.isOverride,
          status,
          snippet,
        };
      })
    );
  } catch (error: any) {
    console.error("Failed to load runs", error?.message ?? error);
    res.status(503).json({ error: "CashGrab database is not reachable.", runs: [] });
  }
});
