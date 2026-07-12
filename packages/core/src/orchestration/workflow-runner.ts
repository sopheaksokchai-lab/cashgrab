import { prisma, ExecutionEventType } from "@repo/database";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { MultiAgentOrchestrator } from "./runtime";
import { AgentFactory } from "../agents/factory";
import { accumulateSessionHistory, ChatMessage, ContextMemoryOptions } from "../data/session";
import { RuleEngine } from "./rule-engine";
import type { OrchestrationPayload } from "./rule-engine";
import type { NextTask } from "./line-manager";
import { logSessionEvent, writeSessionSummary, writeTaskOutputFile } from "./../logging/file-logger";
import { exportFinalReport } from "../reports/final-report-exporter";
import { applyArtifactOperation } from "../reports/artifact-operations";
import { assertSessionNotCancelled } from "./signals";
import { executeBoardroomTool } from "../tools/tool-executor";
import { collectSessionFields, SessionFieldCollectorConfig } from "../data/session-field-collector";

const FOOTBMAC_WORKING_DIR = "C:\\Users\\raych\\OneDrive\\Documents\\FootbMac Working Dir";
const FOOTBMAC_MOVEMENT_PROMPT_TOOL = "footbmac_movement_prompt_writer";

export interface WorkflowRunResult {
  sessionId: string;
  turns: number;
  finalAgentId: string;
  finalPayload: OrchestrationPayload;
  finalMessage: string;
  completed: boolean;
  pausedForHuman?: boolean;
}

interface ProcessedWorkflowTask {
  turnCount: number;
  childTasks: any[];
  terminal: boolean;
  finalAgentId: string;
  finalPayload: OrchestrationPayload;
  finalMessage: string;
  pausedForHuman?: boolean;
}

interface ProcessedWorkflowNodeTask {
  turnCount: number;
  childTasks: any[];
  terminal: boolean;
  finalAgentId: string;
  finalPayload: OrchestrationPayload;
  finalMessage: string;
  nodeName?: string;
  nodeType?: string;
  pausedForHuman?: boolean;
}

interface NodeInputBuilderConfig {
  collectFields?: SessionFieldCollectorConfig | SessionFieldCollectorConfig[];
  mergeMode?: "merge_top_level" | "replace_payload" | "under_key";
  targetKey?: string;
}

interface RuntimeMemoryOverride {
  source?: string;
  fileName?: string;
  fields?: string[];
  mergeMode?: "merge_top_level" | "replace_payload" | "under_key";
  targetKey?: string;
  payload?: any;
}

interface WorkflowLaunchOptions {
  entryNodeId?: string;
  runtimeMemoryOverride?: RuntimeMemoryOverride;
}

export function extractPayload(content: string): OrchestrationPayload {
  const original = content.trim();
  const candidates: string[] = [content.trim()];
  const embedded = content.match(/\{[\s\S]*\}/);
  if (embedded) candidates.push(embedded[0]);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return {
          ...parsed,
          raw: typeof parsed.raw === "string" && parsed.raw.trim() ? parsed.raw : original,
          parsed,
          status: typeof parsed.status === "string" ? parsed.status : "UNKNOWN",
        };
      }
    } catch {
      continue;
    }
  }

  return { status: "COMPLETE", raw: content };
}

function getPath(source: any, selector?: string | null): any {
  if (!selector) return source;
  const normalized = selector.trim().replace(/^\$\./, '').replace(/^\$/, '');
  return normalized.split('.').filter(Boolean).reduce((value, part) => value == null ? undefined : value[part], source);
}

function setPath(target: any, selector: string, value: any) {
  const parts = selector.split('.').filter(Boolean);
  let cursor = target;
  while (parts.length > 1) {
    const part = parts.shift()!;
    if (!cursor[part] || typeof cursor[part] !== 'object') cursor[part] = {};
    cursor = cursor[part];
  }
  if (parts[0]) cursor[parts[0]] = value;
}

function renderTemplate(template: string, payload: any): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key) => {
    const value = getPath(payload, key);
    if (value === undefined || value === null) return '';
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
}

function parseJsonObjectFromText(text: string): any | null {
  const trimmed = String(text || "").trim();
  const candidates = [trimmed];
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const embedded = trimmed.match(/\{[\s\S]*\}/);
  if (embedded?.[0]) candidates.push(embedded[0]);
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      continue;
    }
  }
  return null;
}

function sanitizeJsonFileName(value: any, fallback = "footbmac_movement.json") {
  const raw = String(value || fallback).trim() || fallback;
  const withExt = raw.toLowerCase().endsWith(".json") ? raw : raw + ".json";
  return withExt.replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_").replace(/\s+/g, "_").slice(0, 120) || fallback;
}

function normalizeFootbMacMovementJson(value: any) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Movement output must be a JSON object.");
  }
  const movement = { ...value };
  if (!movement.schemaVersion) movement.schemaVersion = "footbmac.movement.v1";
  if (!movement.name) movement.name = "FootbMac movement";
  if (!Array.isArray(movement.groupMovements)) movement.groupMovements = [];
  if (!Array.isArray(movement.movements)) movement.movements = [];
  if (!Array.isArray(movement.passes)) movement.passes = [];
  if (!movement.groupMovements.length && !movement.movements.length && !movement.passes.length) {
    throw new Error("Movement JSON needs groupMovements, movements, or passes.");
  }
  return movement;
}

function footbMacMovementPrompt(command: string, previousPayload: any, extraInstructions?: string) {
  return [
    "You are the FootbMac After Effects movement JSON writer.",
    "Return only valid JSON. No markdown. No explanation.",
    "The JSON must describe tactical-board group/player movements and use this shape:",
    "{",
    '  "schemaVersion": "footbmac.movement.v1",',
    '  "name": "string",',
    '  "duration": 10,',
    '  "targetComp": "active",',
    '  "groupMovements": [{ "group": "string", "slots": [9, 10], "dx": 0, "dy": 0, "t0": 0, "t1": 2, "ease": "linear | ease" }],',
    '  "movements": [{ "slot": 9, "dx": 0, "dy": 0, "t0": 0, "t1": 2, "ease": "linear | ease" }],',
    '  "passes": []',
    "}",
    "Use slot numbers from the imported FootbMac layout. Positive dx moves right. Positive dy moves down.",
    extraInstructions ? "Extra instructions:\n" + extraInstructions : "",
    "Previous workflow payload, if useful:\n" + JSON.stringify(previousPayload || {}, null, 2),
    "User movement command:\n" + command,
  ].filter(Boolean).join("\n\n");
}

function payloadForLine(payload: OrchestrationPayload, line: NextTask): any {
  if (line.payloadMode === 'WAKE_ONLY') {
    return { status: payload.status ?? 'COMPLETE', wakeOnly: true };
  }

  if (line.payloadMode === 'SELECT_PATH') {
    const selected = getPath(payload, line.payloadSelector);
    return { status: payload.status ?? 'COMPLETE', selectedPath: line.payloadSelector ?? null, content: selected ?? null };
  }

  if (line.payloadMode === 'TEMPLATE') {
    return { status: payload.status ?? 'COMPLETE', content: renderTemplate(line.payloadTemplate || '', payload) };
  }

  return payload;
}

function payloadForConnection(payload: OrchestrationPayload, connection: any): any {
  if (connection.payloadMode === 'WAKE_ONLY') {
    return { status: payload.status ?? 'COMPLETE', wakeOnly: true };
  }

  if (connection.payloadMode === 'SELECT_PATH') {
    const selected = getPath(payload, connection.payloadSelector);
    return { status: payload.status ?? 'COMPLETE', selectedPath: connection.payloadSelector ?? null, content: selected ?? null };
  }

  if (connection.payloadMode === 'TEMPLATE') {
    return { status: payload.status ?? 'COMPLETE', content: renderTemplate(connection.payloadTemplate || '', payload) };
  }

  return payload;
}

function selectedConnectionPayloadIsEmpty(connection: any, selectedPayload: any) {
  if (connection.payloadMode !== 'SELECT_PATH') return false;
  if (connection.config?.allowEmptySelection === true) return false;
  const content = selectedPayload?.content;
  if (content === null || content === undefined) return true;
  if (Array.isArray(content) && content.length === 0) return true;
  if (typeof content === 'string' && !content.trim()) return true;
  return false;
}

function childPayloadsForConnection(connection: any, selectedPayload: any) {
  if (connection.config?.fanOut !== true || !Array.isArray(selectedPayload?.content)) {
    return [{ payload: selectedPayload, branchSuffix: null }];
  }

  const payloadSelector = connection.config?.fanOutPayloadSelector || connection.config?.itemPayloadSelector || "message";
  return selectedPayload.content.map((item: any, index: number) => {
    const selectedItemPayload = getPath(item, payloadSelector) ?? item;
    const itemKey = splitItemKey(selectedItemPayload || item, index);
    return {
      payload: {
        status: selectedPayload.status ?? "COMPLETE",
        selectedPath: connection.payloadSelector ?? null,
        content: selectedItemPayload,
        fanOutIndex: index,
        fanOutCount: selectedPayload.content.length,
        sourceItem: item,
      },
      branchSuffix: `${String(index + 1).padStart(4, "0")}_${itemKey}`,
    };
  });
}

function splitItemKey(item: any, index: number): string {
  const raw =
    item?.segment_routing_id ??
    item?.routing_id ??
    item?.id ??
    item?.segment_name ??
    item?.name ??
    `item_${index + 1}`;
  return String(raw).trim().replace(/[^a-zA-Z0-9_.-]+/g, '_') || `item_${index + 1}`;
}

function splitPayloadsForLine(payload: OrchestrationPayload, line: NextTask, selectedPayload: any): any[] {
  if (line.lineType !== 'SPLIT' || !Array.isArray(selectedPayload?.content)) return [selectedPayload];
  return selectedPayload.content.map((item: any, index: number) => ({
    inputPayload: item && typeof item === 'object' && !Array.isArray(item)
      ? item
      : { status: 'SPLIT_ITEM', content: item },
    branchItemKey: splitItemKey(item, index),
    splitIndex: index,
    splitCount: selectedPayload.content.length,
    sourceSelector: line.payloadSelector ?? null,
    parentStatus: payload.status ?? 'COMPLETE',
  }));
}

function splitBranchKey(group: string, splitPayload: any, targetAgentId: string): string {
  const index = Number.isInteger(splitPayload.splitIndex) ? splitPayload.splitIndex : 0;
  const itemKey = splitPayload.branchItemKey || targetAgentId;
  return [group, String(index + 1).padStart(4, '0') + '_' + itemKey].join(':');
}

function payloadToPrompt(payload: any): string {
  if (typeof payload === 'string') return payload;
  if (payload?.content && typeof payload.content === 'string') return payload.content;
  if (payload?.raw && typeof payload.raw === 'string') return payload.raw;
  if (payload?.userMessage && typeof payload.userMessage === 'string') return payload.userMessage;
  return JSON.stringify(payload, null, 2);
}

function normalizeStrategy(value: any) {
  return ['WAIT_FOR_ALL', 'WAIT_FOR_ANY', 'WAIT_FOR_N'].includes(value) ? value : 'WAIT_FOR_ALL';
}

function workflowConcurrency() {
  const value = Number(process.env.BOARDROOM_WORKFLOW_CONCURRENCY ?? 3);
  if (!Number.isFinite(value)) return 3;
  return Math.max(1, Math.min(20, Math.floor(value)));
}

const NODE_TASK_BUSY_STATUSES = ["PENDING", "RUNNING"];
const HUMAN_WAIT_STATUSES = ["WAITING_WORKFLOW"];

function humanPrompt(action: string, prompt?: string) {
  if (action === "APPROVE") return "Human approved this workflow step. Continue using the previous payload.";
  const cleanPrompt = String(prompt || "").trim();
  return cleanPrompt || "Human responded without extra instructions. Continue using the previous payload.";
}

function nodeCompletionSummary(results: ProcessedWorkflowNodeTask[]) {
  return results
    .filter((result) => result.terminal && !result.pausedForHuman)
    .map((result) => ({
      nodeName: result.nodeName || result.finalPayload?.nodeName || result.finalAgentId,
      nodeType: result.nodeType || result.finalPayload?.nodeType || null,
      status: result.finalPayload?.status || "COMPLETED",
      message: result.finalMessage || "completed",
      outputFile: (result.finalPayload as any)?.outputFile ?? null,
    }));
}

function appendCompletionSummary(message: string, completions: any[]) {
  if (!completions.length) return message;
  const lines = completions.map((completion) => `${completion.nodeName}: completed`);
  const base = String(message || "").trim();
  return (base ? base + "\n\n" : "") + lines.join("\n");
}

export class WorkflowRunner {
  private readonly sessionId: string;
  private readonly orchestrator: MultiAgentOrchestrator;
  private readonly factory: AgentFactory;
  private queuedNodeInputCount = 0;

  constructor(sessionId: string) {
    if (!sessionId) throw new Error("Cannot initialize WorkflowRunner without a valid sessionId.");
    this.sessionId = sessionId;
    this.orchestrator = new MultiAgentOrchestrator(sessionId);
    this.factory = new AgentFactory(this.orchestrator);
  }

  public async runWorkflow(
    userMessage: string,
    entryAgentName = "router-agent",
    workflowId?: string,
    options: WorkflowLaunchOptions = {}
  ): Promise<WorkflowRunResult> {
    await logSessionEvent(this.sessionId, "WORKFLOW_STARTED", { mode: "workflow", workflowId: workflowId ?? null, entryAgentName, userMessage });
    assertSessionNotCancelled(this.sessionId);
    if (workflowId && await this.hasNodeWorkflow(workflowId)) {
      return this.runNodeWorkflow(userMessage, entryAgentName, workflowId, options);
    }
    const entryAgent = await this.factory.createAgentContext(entryAgentName);
    await this.recordUserMessage(entryAgent.id, userMessage, workflowId);

    const rootTask = await (prisma as any).workflowTask.create({
      data: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        agentId: entryAgent.id,
        branchKey: 'root',
        status: 'PENDING',
        inputPayload: { userMessage, status: 'USER_INPUT' } as any,
      },
    });

    const drained = await this.drainWorkflowQueue([rootTask], workflowId);
    const { turns, finalAgentId, finalPayload, finalMessage, pausedForHuman } = drained;

    const result = {
      sessionId: this.sessionId,
      turns,
      finalAgentId,
      finalPayload,
      finalMessage,
      completed: !pausedForHuman,
      pausedForHuman,
    };

    await logSessionEvent(this.sessionId, pausedForHuman ? "WORKFLOW_PAUSED_FOR_HUMAN" : "WORKFLOW_COMPLETED", result);
    await writeSessionSummary(this.sessionId, {
      status: "completed",
      mode: "workflow",
      workflowId: workflowId ?? null,
      entryAgent: entryAgentName,
      turns,
      finalAgentId,
      finalPayload,
    });

    try {
      const exported = await exportFinalReport({
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        entryAgentName,
        turns,
        finalAgentId,
        finalMessage,
        finalPayload,
      });
      await logSessionEvent(this.sessionId, "FINAL_REPORT_EXPORTED", exported);
    } catch (error: any) {
      await logSessionEvent(this.sessionId, "FINAL_REPORT_EXPORT_FAILED", { error: error?.message ?? String(error) });
    }

    return result;
  }

  public async resumeWorkflow(workflowId?: string): Promise<WorkflowRunResult> {
    await logSessionEvent(this.sessionId, "WORKFLOW_RESUME_STARTED", { workflowId: workflowId ?? null });
    assertSessionNotCancelled(this.sessionId);
    if (workflowId && await this.hasNodeWorkflow(workflowId)) {
      return this.resumeNodeWorkflow(workflowId);
    }

    const pendingTasks = await (prisma as any).workflowTask.findMany({
      where: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? undefined,
        status: "PENDING",
      },
      orderBy: { createdAt: "asc" },
    });

    if (!pendingTasks.length) {
      const emptyResult = {
        sessionId: this.sessionId,
        turns: 0,
        finalAgentId: "workflow-runner",
        finalPayload: { status: "NO_PENDING_TASKS" },
        finalMessage: "No pending workflow tasks found.",
        completed: true,
        pausedForHuman: false,
      };
      await logSessionEvent(this.sessionId, "WORKFLOW_RESUME_NO_PENDING_TASKS", emptyResult);
      return emptyResult;
    }

    const drained = await this.drainWorkflowQueue(pendingTasks, workflowId);
    const result = {
      sessionId: this.sessionId,
      turns: drained.turns,
      finalAgentId: drained.finalAgentId,
      finalPayload: drained.finalPayload,
      finalMessage: drained.finalMessage,
      completed: !drained.pausedForHuman,
      pausedForHuman: drained.pausedForHuman,
    };

    await logSessionEvent(this.sessionId, drained.pausedForHuman ? "WORKFLOW_RESUME_PAUSED_FOR_HUMAN" : "WORKFLOW_RESUME_COMPLETED", result);
    await writeSessionSummary(this.sessionId, {
      status: "completed",
      mode: "workflow-resume",
      workflowId: workflowId ?? null,
      turns: result.turns,
      finalAgentId: result.finalAgentId,
      finalPayload: result.finalPayload,
    });

    return result;
  }

  private async hasNodeWorkflow(workflowId: string) {
    const count = await (prisma as any).workflowNode.count({ where: { workflowId, isActive: true } });
    return count > 0;
  }

  private async runNodeWorkflow(userMessage: string, entryAgentName: string, workflowId: string, options: WorkflowLaunchOptions = {}): Promise<WorkflowRunResult> {
    const entryNode = await this.resolveEntryNode(workflowId, entryAgentName, options.entryNodeId);
    if (!entryNode) throw new Error("Node workflow has no entry node.");
    if (entryNode.nodeType === "AGENT" && entryNode.agentId) {
      await this.recordUserMessage(entryNode.agentId, userMessage, workflowId);
    }

    const rootTask = await (prisma as any).workflowNodeTask.create({
      data: {
        sessionId: this.sessionId,
        workflowId,
        nodeId: entryNode.id,
        branchKey: "root",
        status: "PENDING",
        inputPayload: {
          userMessage,
          status: "USER_INPUT",
          ...(options.runtimeMemoryOverride ? { runtimeMemoryOverride: options.runtimeMemoryOverride } : {}),
        } as any,
      },
    });

    const drained = await this.drainNodeWorkflowQueue([rootTask], workflowId);
    const result = {
      sessionId: this.sessionId,
      turns: drained.turns,
      finalAgentId: drained.finalAgentId,
      finalPayload: drained.finalPayload,
      finalMessage: drained.finalMessage,
      completed: !drained.pausedForHuman,
      pausedForHuman: drained.pausedForHuman,
    };

    await logSessionEvent(this.sessionId, drained.pausedForHuman ? "NODE_WORKFLOW_PAUSED_FOR_HUMAN" : "NODE_WORKFLOW_COMPLETED", result);
    await writeSessionSummary(this.sessionId, {
      status: "completed",
      mode: "node-workflow",
      workflowId,
      entryAgent: entryAgentName,
      turns: result.turns,
      finalAgentId: result.finalAgentId,
      finalPayload: result.finalPayload,
    });
    return result;
  }

  private async resumeNodeWorkflow(workflowId: string): Promise<WorkflowRunResult> {
    const pendingTasks = await (prisma as any).workflowNodeTask.findMany({
      where: { sessionId: this.sessionId, workflowId, status: "PENDING" },
      orderBy: { createdAt: "asc" },
    });

    if (!pendingTasks.length) {
      const emptyResult = {
        sessionId: this.sessionId,
        turns: 0,
        finalAgentId: "node-workflow-runner",
        finalPayload: { status: "NO_PENDING_NODE_TASKS" },
        finalMessage: "No pending node workflow tasks found.",
        completed: true,
        pausedForHuman: false,
      };
      await logSessionEvent(this.sessionId, "NODE_WORKFLOW_RESUME_NO_PENDING_TASKS", emptyResult);
      return emptyResult;
    }

    const runnableTasks = await this.selectRunnablePendingNodeTasks(pendingTasks, workflowId);
    if (!runnableTasks.length) {
      const queuedResult = {
        sessionId: this.sessionId,
        turns: 0,
        finalAgentId: "node-workflow-runner",
        finalPayload: { status: "NODE_INPUTS_QUEUED", pendingCount: pendingTasks.length },
        finalMessage: "Node inputs are queued behind active work.",
        completed: false,
        pausedForHuman: true,
      };
      await logSessionEvent(this.sessionId, "NODE_WORKFLOW_RESUME_INPUTS_QUEUED", queuedResult);
      return queuedResult;
    }

    const drained = await this.drainNodeWorkflowQueue(runnableTasks, workflowId);
    const result = {
      sessionId: this.sessionId,
      turns: drained.turns,
      finalAgentId: drained.finalAgentId,
      finalPayload: drained.finalPayload,
      finalMessage: drained.finalMessage,
      completed: !drained.pausedForHuman,
      pausedForHuman: drained.pausedForHuman,
    };
    await logSessionEvent(this.sessionId, drained.pausedForHuman ? "NODE_WORKFLOW_RESUME_PAUSED_FOR_HUMAN" : "NODE_WORKFLOW_RESUME_COMPLETED", result);
    await writeSessionSummary(this.sessionId, {
      status: "completed",
      mode: "node-workflow-resume",
      workflowId,
      turns: result.turns,
      finalAgentId: result.finalAgentId,
      finalPayload: result.finalPayload,
    });
    return result;
  }

  private async resolveEntryNode(workflowId: string, entryAgentName: string, entryNodeId?: string) {
    const nodes = await (prisma as any).workflowNode.findMany({
      where: { workflowId, isActive: true },
      include: { agent: true },
      orderBy: [{ isEntry: "desc" }, { positionY: "asc" }, { positionX: "asc" }, { name: "asc" }],
    });
    if (!nodes.length) return null;
    if (entryNodeId) {
      const byNodeId = nodes.find((node: any) => node.id === entryNodeId);
      if (byNodeId) return byNodeId;
    }
    const byAgentName = nodes.find((node: any) => node.nodeType === "AGENT" && node.agent?.name === entryAgentName);
    if (byAgentName) return byAgentName;
    const explicitEntry = nodes.find((node: any) => node.isEntry);
    if (explicitEntry) return explicitEntry;
    const incoming = await (prisma as any).workflowConnection.findMany({ where: { workflowId, isActive: true }, select: { targetNodeId: true } });
    const incomingIds = new Set(incoming.map((connection: any) => connection.targetNodeId));
    return nodes.find((node: any) => !incomingIds.has(node.id)) || nodes[0];
  }

  private async drainNodeWorkflowQueue(queue: any[], workflowId: string) {
    let turns = 0;
    let finalAgentId = queue[0]?.nodeId ?? "node-workflow-runner";
    let finalPayload: OrchestrationPayload = { status: "UNKNOWN" };
    let finalMessage = "";
    let pausedForHuman = false;
    const terminalResults: ProcessedWorkflowNodeTask[] = [];
    const concurrency = workflowConcurrency();
    await logSessionEvent(this.sessionId, "NODE_WORKFLOW_CONCURRENCY_SET", { concurrency });

    while (queue.length) {
      assertSessionNotCancelled(this.sessionId);
      const batch = queue.splice(0, concurrency);
      await logSessionEvent(this.sessionId, "NODE_WORKFLOW_TASK_BATCH_STARTED", {
        batchSize: batch.length,
        concurrency,
        queuedAfterTake: queue.length,
        turns,
      });

      const results = await Promise.all(batch.map((task) => this.processWorkflowNodeTask(task, workflowId)));
      for (const result of results) {
        turns += result.turnCount;
        finalAgentId = result.finalAgentId;
        finalPayload = result.finalPayload;
        finalMessage = result.finalMessage;
        if (result.pausedForHuman) pausedForHuman = true;
        if (result.terminal) terminalResults.push(result);
        queue.push(...result.childTasks);
      }
      if (this.queuedNodeInputCount > 0) {
        queue.push(...await this.releaseReadyQueuedNodeInputs(queue, workflowId));
      }
    }

    const completions = nodeCompletionSummary(terminalResults);
    if (completions.length > 1) {
      const finalCompletionName = terminalResults.at(-1)?.nodeName || terminalResults.at(-1)?.finalPayload?.nodeName || terminalResults.at(-1)?.finalAgentId;
      const extraCompletions = completions.filter((completion) => completion.nodeName !== finalCompletionName);
      if (extraCompletions.length) {
        finalPayload = {
          ...finalPayload,
          completedNodes: completions,
        };
        finalMessage = appendCompletionSummary(finalMessage, extraCompletions);
      }
    }

    return { turns, finalAgentId, finalPayload, finalMessage, pausedForHuman };
  }

  private async targetNodeInputIsIdle(workflowId: string, nodeId: string) {
    const activeTaskCount = await (prisma as any).workflowNodeTask.count({
      where: {
        sessionId: this.sessionId,
        workflowId,
        nodeId,
        status: { in: NODE_TASK_BUSY_STATUSES },
      },
    });
    if (activeTaskCount > 0) return false;

    const waitingHumanCount = await (prisma as any).humanTask.count({
      where: {
        sessionId: this.sessionId,
        workflowId,
        targetWorkflowNodeId: nodeId,
        status: { in: HUMAN_WAIT_STATUSES },
      },
    });
    return waitingHumanCount === 0;
  }

  private async selectRunnablePendingNodeTasks(tasks: any[], workflowId: string) {
    if (!tasks.length) return [];
    const targetNodeIds = Array.from(new Set(tasks.map((task) => task.nodeId).filter(Boolean)));
    const [runningTasks, waitingHumanTasks] = await Promise.all([
      (prisma as any).workflowNodeTask.findMany({
        where: {
          sessionId: this.sessionId,
          workflowId,
          nodeId: { in: targetNodeIds },
          status: "RUNNING",
        },
        select: { nodeId: true },
      }),
      (prisma as any).humanTask.findMany({
        where: {
          sessionId: this.sessionId,
          workflowId,
          targetWorkflowNodeId: { in: targetNodeIds },
          status: { in: HUMAN_WAIT_STATUSES },
        },
        select: { targetWorkflowNodeId: true },
      }),
    ]);

    const busyNodeIds = new Set<string>([
      ...runningTasks.map((task: any) => task.nodeId).filter(Boolean),
      ...waitingHumanTasks.map((task: any) => task.targetWorkflowNodeId).filter(Boolean),
    ]);
    const releasedNodeIds = new Set<string>();
    const runnable: any[] = [];
    const queued: any[] = [];
    for (const task of tasks) {
      if (!task?.nodeId || busyNodeIds.has(task.nodeId) || releasedNodeIds.has(task.nodeId)) {
        queued.push(task);
        continue;
      }
      runnable.push(task);
      releasedNodeIds.add(task.nodeId);
    }
    if (queued.length) {
      this.queuedNodeInputCount += queued.length;
      await logSessionEvent(this.sessionId, "NODE_INPUT_QUEUE_HELD", {
        workflowId,
        runnableCount: runnable.length,
        queuedCount: queued.length,
        queuedNodeIds: Array.from(new Set(queued.map((task) => task.nodeId).filter(Boolean))),
      });
    }
    return runnable;
  }

  private async releaseReadyQueuedNodeInputs(queue: any[], workflowId: string) {
    const queuedTaskIds = new Set(queue.map((task) => task.id).filter(Boolean));
    const queuedNodeIds = new Set(queue.map((task) => task.nodeId).filter(Boolean));
    const pendingTasks = await (prisma as any).workflowNodeTask.findMany({
      where: {
        sessionId: this.sessionId,
        workflowId,
        status: "PENDING",
      },
      orderBy: { createdAt: "asc" },
      take: 200,
    });
    const candidates = pendingTasks.filter((task: any) => !queuedTaskIds.has(task.id));
    if (!candidates.length) {
      this.queuedNodeInputCount = 0;
      return [];
    }

    const targetNodeIds = Array.from(new Set(candidates.map((task: any) => task.nodeId).filter(Boolean)));
    const [runningTasks, waitingHumanTasks] = await Promise.all([
      (prisma as any).workflowNodeTask.findMany({
        where: {
          sessionId: this.sessionId,
          workflowId,
          nodeId: { in: targetNodeIds },
          status: "RUNNING",
        },
        select: { nodeId: true },
      }),
      (prisma as any).humanTask.findMany({
        where: {
          sessionId: this.sessionId,
          workflowId,
          targetWorkflowNodeId: { in: targetNodeIds },
          status: { in: HUMAN_WAIT_STATUSES },
        },
        select: { targetWorkflowNodeId: true },
      }),
    ]);
    const busyNodeIds = new Set<string>([
      ...runningTasks.map((task: any) => task.nodeId).filter(Boolean),
      ...waitingHumanTasks.map((task: any) => task.targetWorkflowNodeId).filter(Boolean),
      ...queuedNodeIds,
    ]);
    const releasedNodeIds = new Set<string>();
    const released: any[] = [];
    for (const task of candidates) {
      if (!task?.nodeId || busyNodeIds.has(task.nodeId) || releasedNodeIds.has(task.nodeId)) continue;
      released.push(task);
      releasedNodeIds.add(task.nodeId);
    }
    if (released.length) {
      await logSessionEvent(this.sessionId, "NODE_INPUT_QUEUE_RELEASED", {
        workflowId,
        releasedCount: released.length,
        releasedTaskIds: released.map((task) => task.id),
        releasedNodeIds: Array.from(releasedNodeIds),
      });
    }
    this.queuedNodeInputCount = Math.max(0, candidates.length - released.length);
    return released;
  }

  private async processWorkflowNodeTask(task: any, workflowId: string): Promise<ProcessedWorkflowNodeTask> {
    assertSessionNotCancelled(this.sessionId);
    const node = await (prisma as any).workflowNode.findUnique({
      where: { id: task.nodeId },
      include: { agent: true, humanAssignee: true },
    });
    if (!node) throw new Error("Workflow node not found.");

    await (prisma as any).workflowNodeTask.update({
      where: { id: task.id },
      data: { status: "RUNNING", startedAt: new Date() },
    });

    try {
      const preparedTask = await this.prepareNodeTaskInput(task, node, workflowId);
      if (node.nodeType === "AGENT") return this.processAgentNodeTask(preparedTask, node, workflowId);
      if (node.nodeType === "HUMAN") return this.processHumanNodeTask(preparedTask, node, workflowId);
      if (node.nodeType === "MERGE") return this.processMergeNodeTask(preparedTask, node, workflowId);
      if (node.nodeType === "TOOL") return this.processToolNodeTask(preparedTask, node, workflowId);
      return this.processPassThroughNodeTask(preparedTask, node, workflowId);
    } catch (error: any) {
      await (prisma as any).workflowNodeTask.update({
        where: { id: task.id },
        data: { status: "FAILED", errorMessage: error?.message ?? "Unknown node task failure", completedAt: new Date() },
      });
      throw error;
    }
  }

  private async prepareNodeTaskInput(task: any, node: any, workflowId: string) {
    const runtimeMemory = task.inputPayload?.runtimeMemoryOverride as RuntimeMemoryOverride | undefined;
    const builder = node.config?.inputBuilder as NodeInputBuilderConfig | undefined;
    if (!runtimeMemory?.payload && !builder?.collectFields) return task;

    let collected: any = {};
    const collectors = builder?.collectFields
      ? (Array.isArray(builder.collectFields) ? builder.collectFields : [builder.collectFields])
      : [];
    if (runtimeMemory?.payload && typeof runtimeMemory.payload === "object") {
      collected = runtimeMemory.payload;
    } else {
      for (const collector of collectors) {
        const result = await collectSessionFields(collector, {
          sessionId: this.sessionId,
          workflowId,
          currentNodeId: node.id,
          currentTaskId: task.id,
          incomingPayload: task.inputPayload,
        });
        collected = { ...collected, ...result };
      }
    }

    const rawInputPayload = task.inputPayload && typeof task.inputPayload === "object" && !Array.isArray(task.inputPayload)
      ? task.inputPayload
      : { content: task.inputPayload };
    const { runtimeMemoryOverride: _runtimeMemoryOverride, ...inputPayload } = rawInputPayload;
    const mergeMode = runtimeMemory?.payload
      ? (runtimeMemory.mergeMode || "replace_payload")
      : (builder?.mergeMode || "merge_top_level");
    const targetKey = runtimeMemory?.targetKey || builder?.targetKey || "inputBuilder";
    const preparedPayload =
      mergeMode === "replace_payload"
        ? collected
        : mergeMode === "under_key"
          ? { ...inputPayload, [targetKey]: collected }
          : { ...inputPayload, ...collected };

    const inputBuilderLog = await writeTaskOutputFile(this.sessionId, {
      turn: 0,
      taskId: task.id,
      agentName: node.name + "-input-builder",
      branchKey: task.branchKey ?? null,
      kind: "node-input-builder-json",
      content: JSON.stringify(
        {
          nodeId: node.id,
          nodeName: node.name,
          taskId: task.id,
          workflowId,
          source: runtimeMemory?.payload ? "runtime_memory_override" : "node_input_builder",
          memoryFileName: runtimeMemory?.fileName || null,
          selectedFields: runtimeMemory?.fields || null,
          mergeMode,
          targetKey: mergeMode === "under_key" ? targetKey : null,
          collectors,
          incomingPayload: inputPayload,
          collected,
          preparedPayload,
        },
        null,
        2
      ),
    });

    await (prisma as any).workflowNodeTask.update({
      where: { id: task.id },
      data: { inputPayload: preparedPayload as any },
    });
    await logSessionEvent(this.sessionId, "NODE_INPUT_BUILDER_APPLIED", {
      nodeId: node.id,
      nodeName: node.name,
      taskId: task.id,
      source: runtimeMemory?.payload ? "runtime_memory_override" : "node_input_builder",
      memoryFileName: runtimeMemory?.fileName || null,
      mergeMode,
      collectedKeys: Object.keys(collected),
      payloadLogPath: inputBuilderLog?.logPath ?? null,
    });
    return { ...task, inputPayload: preparedPayload, runtimeMemoryMergeMode: runtimeMemory?.payload ? mergeMode : null };
  }

  private async processAgentNodeTask(task: any, node: any, workflowId: string): Promise<ProcessedWorkflowNodeTask> {
    if (!node.agentId) throw new Error("Agent node '" + node.name + "' has no linked agent.");
    const agent = await this.factory.createAgentContextById(node.agentId);
    const memoryOptions = this.contextMemoryOptions(agent);
    const inputBuilder = node.config?.inputBuilder as NodeInputBuilderConfig | undefined;
    const runtimeMemoryMergeMode = task.runtimeMemoryMergeMode;
    if (runtimeMemoryMergeMode === "replace_payload" || inputBuilder?.mergeMode === "replace_payload") {
      memoryOptions.contextMode = "TASK_ONLY";
      await logSessionEvent(this.sessionId, "NODE_CONTEXT_HISTORY_SUPPRESSED", {
        nodeId: node.id,
        nodeName: node.name,
        taskId: task.id,
        reason: "selected_memory_only",
      });
    }
    const history: ChatMessage[] = await accumulateSessionHistory(this.sessionId, memoryOptions);
    const taskPrompt = payloadToPrompt(task.inputPayload);
    const conversation: ChatMessage[] = [...history, { role: "user", content: taskPrompt }];

    const reply = await this.orchestrator.executeAgentLlmTurn(agent, conversation, {
      workflowId,
      taskId: null,
      branchKey: task.branchKey ?? null,
    });

    const finalMessage = reply?.content ?? "";
    let finalPayload = extractPayload(finalMessage);
    const outputFile = await writeTaskOutputFile(this.sessionId, {
      turn: 0,
      taskId: task.id,
      agentName: agent.name,
      branchKey: task.branchKey ?? null,
      kind: "llm-output",
      content: finalMessage,
    });
    if (outputFile) (finalPayload as any).outputFile = outputFile;

    await (prisma as any).workflowNodeTask.update({
      where: { id: task.id },
      data: { status: "COMPLETED", outputPayload: finalPayload as any, completedAt: new Date() },
    });

    const childTasks = await this.createNodeChildren(node, task, finalPayload, workflowId);
    return { turnCount: 1, childTasks, terminal: !childTasks.length, finalAgentId: agent.id, finalPayload, finalMessage, nodeName: node.name, nodeType: node.nodeType };
  }

  private async processHumanNodeTask(task: any, node: any, workflowId: string): Promise<ProcessedWorkflowNodeTask> {
    if (task.inputPayload?.status === "HUMAN_APPROVED" || task.inputPayload?.status === "HUMAN_RESPONDED") {
      const finalPayload: OrchestrationPayload = {
        status: task.inputPayload.status,
        humanAction: task.inputPayload.humanAction,
        humanPrompt: task.inputPayload.humanPrompt,
        humanTaskId: task.inputPayload.humanTaskId,
        previousPayload: task.inputPayload.previousPayload,
      };
      await (prisma as any).workflowNodeTask.update({
        where: { id: task.id },
        data: { status: "COMPLETED", outputPayload: finalPayload as any, completedAt: new Date() },
      });
      const childTasks = await this.createNodeChildren(node, task, finalPayload, workflowId);
      return { turnCount: 0, childTasks, terminal: !childTasks.length, finalAgentId: "human:" + node.id, finalPayload, finalMessage: finalPayload.humanPrompt || "Human response received.", nodeName: node.name, nodeType: node.nodeType };
    }

    await this.createHumanNodeWaitTask({ node, task, workflowId, selectedPayload: task.inputPayload });
    await (prisma as any).workflowNodeTask.update({
      where: { id: task.id },
      data: { status: "COMPLETED", outputPayload: { status: "WAITING_FOR_HUMAN", nodeId: node.id } as any, completedAt: new Date() },
    });
    return {
      turnCount: 0,
      childTasks: [],
      terminal: false,
      finalAgentId: "human:" + node.id,
      finalPayload: { status: "WAITING_FOR_HUMAN", nodeId: node.id },
      finalMessage: "Waiting for human input.",
      nodeName: node.name,
      nodeType: node.nodeType,
      pausedForHuman: true,
    };
  }

  private async processMergeNodeTask(task: any, node: any, workflowId: string): Promise<ProcessedWorkflowNodeTask> {
    const mergeGroup = node.id;
    await (prisma as any).workflowNodeTask.update({
      where: { id: task.id },
      data: { status: "COMPLETED", mergeGroup, outputPayload: task.inputPayload as any, completedAt: new Date() },
    });

    const incomingCount = await (prisma as any).workflowConnection.count({ where: { workflowId, targetNodeId: node.id, isActive: true } });
    const requiredCount = Number(node.config?.requiredCount || incomingCount || 1);
    const completedInputs = await (prisma as any).workflowNodeTask.findMany({
      where: { sessionId: this.sessionId, workflowId, nodeId: node.id, status: "COMPLETED" },
      orderBy: { completedAt: "asc" },
    });

    const distinctInputs = new Map<string, any>();
    for (const input of completedInputs) distinctInputs.set(input.branchKey || input.connectionId || input.id, input);
    if (distinctInputs.size < requiredCount) {
      await logSessionEvent(this.sessionId, "NODE_MERGE_WAITING", { nodeId: node.id, mergeGroup, readyCount: distinctInputs.size, requiredCount });
      return { turnCount: 0, childTasks: [], terminal: false, finalAgentId: "merge:" + node.id, finalPayload: { status: "MERGE_WAITING", readyCount: distinctInputs.size, requiredCount }, finalMessage: "Merge waiting.", nodeName: node.name, nodeType: node.nodeType };
    }

    const releaseClaim = await (prisma as any).workflowNodeTask.count({
      where: { sessionId: this.sessionId, workflowId, nodeId: node.id, branchKey: mergeGroup + ":merged" },
    });
    if (releaseClaim) {
      return { turnCount: 0, childTasks: [], terminal: false, finalAgentId: "merge:" + node.id, finalPayload: { status: "MERGE_ALREADY_RELEASED" }, finalMessage: "Merge already released.", nodeName: node.name, nodeType: node.nodeType };
    }

    const finalPayload: OrchestrationPayload = { status: "MERGED", mergeGroup, inputs: {}, inputList: [] };
    for (const input of distinctInputs.values()) {
      const key = input.branchKey || input.connectionId || input.id;
      (finalPayload as any).inputs[key] = input.outputPayload;
      (finalPayload as any).inputList.push({ key, nodeTaskId: input.id, branchKey: input.branchKey, output: input.outputPayload });
    }
    await logSessionEvent(this.sessionId, "NODE_MERGE_RELEASED", { nodeId: node.id, mergeGroup, requiredCount, readyCount: distinctInputs.size });
    const childTasks = await this.createNodeChildren(node, { ...task, branchKey: mergeGroup + ":merged" }, finalPayload, workflowId);
    return { turnCount: 0, childTasks, terminal: !childTasks.length, finalAgentId: "merge:" + node.id, finalPayload, finalMessage: "Merge released.", nodeName: node.name, nodeType: node.nodeType };
  }

  private async processToolNodeTask(task: any, node: any, workflowId: string): Promise<ProcessedWorkflowNodeTask> {
    const config = node.config && typeof node.config === "object" && !Array.isArray(node.config) ? node.config : {};
    const inputPayload = task.inputPayload && typeof task.inputPayload === "object" && !Array.isArray(task.inputPayload) ? task.inputPayload : {};
    const toolName = String(config.tool || config.toolId || node.connectorId || config.action || "").trim();
    if (!toolName) throw new Error("Tool node '" + node.name + "' needs config.tool or config.toolId.");

    if (toolName === FOOTBMAC_MOVEMENT_PROMPT_TOOL) {
      return this.processFootbMacMovementPromptTool(task, node, workflowId, config, inputPayload);
    }

    const args: any = {
      ...inputPayload,
      ...config,
      inputPayload,
    };

    if (!args.rootPath) {
      args.rootPath =
        config.rootPath ??
        inputPayload.rootPath ??
        inputPayload.folderPath ??
        inputPayload.path ??
        inputPayload.content?.rootPath ??
        inputPayload.content?.folderPath ??
        inputPayload.content?.path;
    }

    await logSessionEvent(this.sessionId, "NODE_TOOL_STARTED", {
      nodeId: node.id,
      nodeName: node.name,
      toolName,
      branchKey: task.branchKey ?? null,
    });

    const result = await executeBoardroomTool(toolName, args, {
      sessionId: this.sessionId,
      workflowId,
      taskId: task.id,
      branchKey: task.branchKey ?? null,
    });
    if (!result.ok) throw new Error(result.message || "Tool node failed: " + toolName);

    const finalPayload: OrchestrationPayload = {
      status: result.data?.status || "TOOL_COMPLETE",
      nodeType: node.nodeType,
      nodeName: node.name,
      tool: toolName,
      message: result.message,
      data: result.data,
      artifacts: result.artifacts,
    };

    const outputFile = await writeTaskOutputFile(this.sessionId, {
      turn: 0,
      taskId: task.id,
      agentName: node.name,
      branchKey: task.branchKey ?? null,
      kind: "tool-output-json",
      content: JSON.stringify(finalPayload, null, 2),
    });
    if (outputFile) (finalPayload as any).outputFile = outputFile;

    await (prisma as any).workflowNodeTask.update({
      where: { id: task.id },
      data: { status: "COMPLETED", outputPayload: finalPayload as any, completedAt: new Date() },
    });
    await logSessionEvent(this.sessionId, "NODE_TOOL_COMPLETED", {
      nodeId: node.id,
      nodeName: node.name,
      toolName,
      artifactCount: result.artifacts.length,
    });
    const childTasks = await this.createNodeChildren(node, task, finalPayload, workflowId);
    return { turnCount: 0, childTasks, terminal: !childTasks.length, finalAgentId: "tool:" + node.id, finalPayload, finalMessage: result.message, nodeName: node.name, nodeType: node.nodeType };
  }

  private async processFootbMacMovementPromptTool(task: any, node: any, workflowId: string, config: any, inputPayload: any): Promise<ProcessedWorkflowNodeTask> {
    if (inputPayload.status !== "HUMAN_RESPONDED") {
      await this.createFootbMacMovementPromptWaitTask({ node, task, workflowId, selectedPayload: inputPayload, config });
      await (prisma as any).workflowNodeTask.update({
        where: { id: task.id },
        data: { status: "WAITING_HUMAN" },
      });
      return {
        turnCount: 0,
        childTasks: [],
        terminal: false,
        finalAgentId: "tool:" + node.id,
        finalPayload: { status: "WAITING_FOR_MOVEMENT_PROMPT", nodeType: node.nodeType, nodeName: node.name },
        finalMessage: "FootbMac movement prompt opened.",
        nodeName: node.name,
        nodeType: node.nodeType,
        pausedForHuman: true,
      };
    }

    await logSessionEvent(this.sessionId, "FOOTBMAC_MOVEMENT_PROMPT_RECEIVED", {
      nodeId: node.id,
      nodeName: node.name,
      humanTaskId: inputPayload.humanTaskId ?? null,
      promptPreview: String(inputPayload.humanPrompt || "").slice(0, 1000),
    });

    const previousPayload = inputPayload.previousPayload?.payload ?? inputPayload.previousPayload ?? {};
    const command = String(inputPayload.humanPrompt || "").trim();
    if (!command) throw new Error("FootbMac movement prompt is empty.");

    let rawMovement: any = null;
    const allowRawJson = config.allowRawJson !== false;
    if (allowRawJson) rawMovement = parseJsonObjectFromText(command);

    let agentName: string | null = null;
    let agentId: string | null = null;
    let rawAgentResponse = "";
    if (!rawMovement) {
      agentId = String(config.agentId || config.movementAgentId || "").trim() || null;
      agentName = String(config.agentName || config.movementAgentName || "").trim() || null;
      if (!agentId && !agentName) {
        throw new Error("FootbMac Movement Prompt Writer needs agentId/agentName, or direct valid JSON typed into the prompt box.");
      }
      const agent = agentId ? await this.factory.createAgentContextById(agentId) : await this.factory.createAgentContext(agentName!);
      agentId = agent.id;
      agentName = agent.name ?? agentName;
      const prompt = footbMacMovementPrompt(command, previousPayload, config.promptInstructions);
      const response = await this.orchestrator.executeAgentLlmTurn(agent, [{ role: "user", content: prompt }], {
        workflowId,
        taskId: task.id,
        branchKey: task.branchKey ?? null,
        runMode: "workflow",
      });
      rawAgentResponse = String(response?.content || "");
      rawMovement = parseJsonObjectFromText(rawAgentResponse);
      if (!rawMovement) throw new Error("Mapped movement agent did not return valid JSON.");
    }

    const movement = normalizeFootbMacMovementJson(rawMovement);
    const workingDirectory = resolve(String(config.workingDirectory || config.working_directory || FOOTBMAC_WORKING_DIR));
    await mkdir(workingDirectory, { recursive: true });
    const fileName = sanitizeJsonFileName(config.outputFileName || config.output_file_name || movement.fileName || movement.name || "footbmac_movement.json");
    const movementJsonPath = join(workingDirectory, fileName);
    await writeFile(movementJsonPath, JSON.stringify(movement, null, 2), "utf8");

    const finalPayload: OrchestrationPayload = {
      status: "completed",
      nodeType: node.nodeType,
      nodeName: node.name,
      tool: FOOTBMAC_MOVEMENT_PROMPT_TOOL,
      message: "FootbMac movement JSON written.",
      workingDirectory,
      movementJsonPath,
      movementFileName: fileName,
      movement,
      agentId,
      agentName,
      rawAgentResponse,
      previousPayload,
    };

    const outputFile = await writeTaskOutputFile(this.sessionId, {
      turn: 0,
      taskId: task.id,
      agentName: node.name,
      branchKey: task.branchKey ?? null,
      kind: "tool-output-json",
      content: JSON.stringify(finalPayload, null, 2),
    });
    if (outputFile) (finalPayload as any).outputFile = outputFile;

    await (prisma as any).workflowNodeTask.update({
      where: { id: task.id },
      data: { status: "COMPLETED", outputPayload: finalPayload as any, completedAt: new Date() },
    });
    await logSessionEvent(this.sessionId, "FOOTBMAC_MOVEMENT_JSON_WRITTEN", {
      nodeId: node.id,
      nodeName: node.name,
      movementJsonPath,
      agentId,
      agentName,
    });
    const childTasks = await this.createNodeChildren(node, task, finalPayload, workflowId);
    return {
      turnCount: rawAgentResponse ? 1 : 0,
      childTasks,
      terminal: !childTasks.length,
      finalAgentId: "tool:" + node.id,
      finalPayload,
      finalMessage: "FootbMac movement JSON written: " + movementJsonPath,
      nodeName: node.name,
      nodeType: node.nodeType,
    };
  }

  private async createFootbMacMovementPromptWaitTask(input: { node: any; task: any; workflowId: string; selectedPayload: any; config: any }) {
    const { node, task, workflowId, selectedPayload, config } = input;
    const humanTask = await (prisma as any).humanTask.create({
      data: {
        title: "FootbMac movement prompt: " + node.name,
        description: config.promptBoxDescription || "Describe the player/group movement to apply in After Effects, or paste valid movement JSON.",
        status: "WAITING_WORKFLOW",
        assigneeHumanAgentId: node.humanAssigneeId ?? null,
        workflowId,
        sessionId: this.sessionId,
        targetWorkflowNodeId: node.id,
        parentWorkflowNodeTaskId: task.id,
        actionType: "FOOTBMAC_MOVEMENT_PROMPT",
        inputPayload: {
          status: "WAITING_FOR_MOVEMENT_PROMPT",
          nodeId: node.id,
          nodeName: node.name,
          branchKey: task.branchKey ?? null,
          payload: {
            payload: selectedPayload,
            config,
          },
        } as any,
      },
    });

    await logSessionEvent(this.sessionId, "FOOTBMAC_MOVEMENT_PROMPT_WAIT_CREATED", {
      humanTaskId: humanTask.id,
      nodeId: node.id,
      nodeName: node.name,
      outputFileName: config.outputFileName ?? null,
    });
  }

  private async processPassThroughNodeTask(task: any, node: any, workflowId: string): Promise<ProcessedWorkflowNodeTask> {
    const finalPayload: OrchestrationPayload = {
      ...(task.inputPayload || {}),
      status: task.inputPayload?.status || "COMPLETE",
      nodeType: node.nodeType,
      nodeName: node.name,
    };
    await (prisma as any).workflowNodeTask.update({
      where: { id: task.id },
      data: { status: "COMPLETED", outputPayload: finalPayload as any, completedAt: new Date() },
    });
    await logSessionEvent(this.sessionId, "NODE_PASSTHROUGH_COMPLETED", { nodeId: node.id, nodeType: node.nodeType, nodeName: node.name });
    const childTasks = await this.createNodeChildren(node, task, finalPayload, workflowId);
    return { turnCount: 0, childTasks, terminal: !childTasks.length, finalAgentId: "node:" + node.id, finalPayload, finalMessage: "Node completed.", nodeName: node.name, nodeType: node.nodeType };
  }

  private async createNodeChildren(node: any, parentTask: any, payload: OrchestrationPayload, workflowId: string) {
    const childTasks: any[] = [];
    const connections = await (prisma as any).workflowConnection.findMany({
      where: { workflowId, sourceNodeId: node.id, isActive: true },
      orderBy: [{ priority: "asc" }, { name: "asc" }],
    });
    for (const connection of connections) {
      if (!RuleEngine.evaluate(payload, connection.conditionRule)) continue;
      const selectedPayload = payloadForConnection(payload, connection);
      if (selectedConnectionPayloadIsEmpty(connection, selectedPayload)) {
        await logSessionEvent(this.sessionId, "NODE_CONNECTION_SKIPPED_EMPTY_SELECTION", {
          connectionId: connection.id,
          connectionName: connection.name,
          sourceNodeId: node.id,
          targetNodeId: connection.targetNodeId,
          selector: connection.payloadSelector ?? null,
        });
        continue;
      }
      const connectionPayloads = childPayloadsForConnection(connection, selectedPayload);
      if (connection.config?.fanOut === true) {
        await logSessionEvent(this.sessionId, "NODE_CONNECTION_FAN_OUT", {
          connectionId: connection.id,
          connectionName: connection.name,
          sourceNodeId: node.id,
          targetNodeId: connection.targetNodeId,
          selector: connection.payloadSelector ?? null,
          itemCount: connectionPayloads.length,
        });
      }
      for (const child of connectionPayloads) {
        const branchKey = [parentTask.branchKey || node.id, connection.id, child.branchSuffix].filter(Boolean).join(":");
        const targetIdle = await this.targetNodeInputIsIdle(workflowId, connection.targetNodeId);
        const childTask = await (prisma as any).workflowNodeTask.create({
          data: {
            sessionId: this.sessionId,
            workflowId,
            nodeId: connection.targetNodeId,
            connectionId: connection.id,
            parentNodeTaskId: parentTask.id,
            branchKey,
            status: "PENDING",
            inputPayload: child.payload as any,
          },
        });
        if (targetIdle) {
          childTasks.push(childTask);
        } else {
          this.queuedNodeInputCount += 1;
          await logSessionEvent(this.sessionId, "NODE_INPUT_QUEUED", {
            workflowId,
            sourceNodeId: node.id,
            targetNodeId: connection.targetNodeId,
            connectionId: connection.id,
            taskId: childTask.id,
            branchKey,
          });
        }
      }
    }
    return childTasks;
  }

  private async createHumanNodeWaitTask(input: { node: any; task: any; workflowId: string; selectedPayload: any }) {
    const { node, task, workflowId, selectedPayload } = input;
    const humanTask = await (prisma as any).humanTask.create({
      data: {
        title: "Human input required: " + node.name,
        description: node.config?.instructions || "Approve this workflow step or respond with instructions before the workflow continues.",
        status: "WAITING_WORKFLOW",
        assigneeHumanAgentId: node.humanAssigneeId ?? null,
        workflowId,
        sessionId: this.sessionId,
        targetWorkflowNodeId: node.id,
        parentWorkflowNodeTaskId: task.id,
        actionType: "RESPOND_OR_APPROVE",
        inputPayload: {
          status: "WAITING_FOR_HUMAN",
          nodeId: node.id,
          nodeName: node.name,
          branchKey: task.branchKey ?? null,
          payload: selectedPayload,
        } as any,
      },
    });

    await logSessionEvent(this.sessionId, "NODE_HUMAN_WAIT_CREATED", {
      humanTaskId: humanTask.id,
      nodeId: node.id,
      assigneeHumanAgentId: node.humanAssigneeId ?? null,
    });
  }

  private async drainWorkflowQueue(queue: any[], workflowId?: string) {
    let turns = 0;
    let finalAgentId = queue[0]?.agentId ?? "workflow-runner";
    let finalPayload: OrchestrationPayload = { status: "UNKNOWN" };
    let finalMessage = "";
    let pausedForHuman = false;
    const concurrency = workflowConcurrency();
    await logSessionEvent(this.sessionId, "WORKFLOW_CONCURRENCY_SET", { concurrency });

    while (queue.length) {
      assertSessionNotCancelled(this.sessionId);
      const batch = queue.splice(0, concurrency);
      await logSessionEvent(this.sessionId, "WORKFLOW_TASK_BATCH_STARTED", {
        batchSize: batch.length,
        concurrency,
        queuedAfterTake: queue.length,
        turns,
      });

      const results = await Promise.all(batch.map((task) => this.processWorkflowTask(task, workflowId)));
      for (const result of results) {
        turns += result.turnCount;
        finalAgentId = result.finalAgentId;
        finalPayload = result.finalPayload;
        finalMessage = result.finalMessage;
        if ((result as any).pausedForHuman) pausedForHuman = true;
        queue.push(...result.childTasks);
      }
    }

    return { turns, finalAgentId, finalPayload, finalMessage, pausedForHuman };
  }

  private async processWorkflowTask(task: any, workflowId?: string): Promise<ProcessedWorkflowTask> {
    assertSessionNotCancelled(this.sessionId);
    const childTasks: any[] = [];
    const agent = await this.factory.createAgentContextById(task.agentId);
    let finalPayload: OrchestrationPayload = { status: "UNKNOWN" };
    let finalMessage = "";
    let pausedForHuman = false;

    await (prisma as any).workflowTask.update({
      where: { id: task.id },
      data: { status: 'RUNNING', startedAt: new Date() },
    });

    try {
      const history: ChatMessage[] = await accumulateSessionHistory(this.sessionId, this.contextMemoryOptions(agent));
      const taskPrompt = payloadToPrompt(task.inputPayload);
      const conversation: ChatMessage[] = [...history, { role: 'user', content: taskPrompt }];

      const reply = await this.orchestrator.executeAgentLlmTurn(agent, conversation, {
        workflowId: workflowId ?? null,
        lineId: task.lineId ?? null,
        taskId: task.id,
        branchKey: task.branchKey ?? null,
      });

      finalMessage = reply?.content ?? "";
      finalPayload = extractPayload(finalMessage);
      const outputFile = await writeTaskOutputFile(this.sessionId, {
        turn: 0,
        taskId: task.id,
        agentName: agent.name,
        branchKey: task.branchKey ?? null,
        kind: "llm-output",
        content: finalMessage,
      });
      if (outputFile) {
        (finalPayload as any).outputFile = outputFile;
      }

      if (task.lineId) {
        const incomingLine = await prisma.orchestrationLine.findUnique({
          where: { id: task.lineId },
          include: {
            sourceAgent: { select: { name: true } },
            targetAgent: { select: { name: true } },
          },
        });
        if (incomingLine?.artifactOperation === "RENDER_REPORT_PDF") {
          finalPayload = await applyArtifactOperation({
            lineId: incomingLine.id,
            lineName: incomingLine.name,
            artifactOperation: incomingLine.artifactOperation,
            artifactInputType: incomingLine.artifactInputType,
            artifactSchema: incomingLine.artifactSchema,
            artifactOutputFormats: incomingLine.artifactOutputFormats,
            artifactDedupeKeys: incomingLine.artifactDedupeKeys,
            artifactFileName: incomingLine.artifactFileName,
          }, finalPayload, {
            sessionId: this.sessionId,
            workflowId: workflowId ?? null,
            sourceAgentId: incomingLine.sourceAgentId,
            targetAgentId: incomingLine.targetAgentId,
          });
        }
      }

      await (prisma as any).workflowTask.update({
        where: { id: task.id },
        data: { status: 'COMPLETED', outputPayload: finalPayload as any, completedAt: new Date() },
      });

      const step = await this.orchestrator.resolveNextAgent(agent.id, finalPayload, workflowId);

      if (!step.nextTasks.length) {
        return {
          turnCount: 1,
          childTasks,
          terminal: true,
          finalAgentId: agent.id,
          finalPayload,
          finalMessage,
        };
      }

      const processedSplitGroups = new Set<string>();

      for (const next of step.nextTasks) {
          let selectedPayload = payloadForLine(finalPayload, next);
          if (next.lineType === 'MERGE') {
            const branchKey = task.branchKey || next.mergeGroup || next.lineId;
            const payloadWithMeta = { ...selectedPayload, taskId: task.id, branchKey };
            await this.orchestrator.executeAgentHop(agent.id, next.targetAgentId, payloadWithMeta as any, workflowId);

            const mergeTask = await (prisma as any).workflowTask.update({
              where: { id: task.id },
              data: { mergeGroup: next.mergeGroup ?? next.lineId },
            });
            const released = await this.releaseMergeIfReady(next, mergeTask, workflowId);
            if (released) childTasks.push(released);
            continue;
          }

          if (next.lineType === 'RETRY') {
            const limit = next.retryLimit ?? 3;
            const retryCount = await (prisma as any).workflowTask.count({
              where: { sessionId: this.sessionId, lineId: next.lineId, agentId: next.targetAgentId },
            });
            if (retryCount >= limit) {
              await logSessionEvent(this.sessionId, 'RETRY_LIMIT_REACHED', { lineId: next.lineId, targetAgentId: next.targetAgentId, limit });
              continue;
            }
            if (next.retryPrompt) {
              (selectedPayload as any).retryInstruction = renderTemplate(next.retryPrompt, finalPayload);
            }
          }

          if (next.lineType === 'HUMAN_WAIT') {
            selectedPayload = await applyArtifactOperation(next, selectedPayload, {
              sessionId: this.sessionId,
              workflowId: workflowId ?? null,
              sourceAgentId: agent.id,
              targetAgentId: next.targetAgentId,
            });

            const branchKey = task.branchKey || next.lineId;
            await this.createHumanWaitTask({
              next,
              sourceAgentId: agent.id,
              parentTaskId: task.id,
              workflowId,
              branchKey,
              selectedPayload,
            });
            pausedForHuman = true;
            continue;
          }

          if (next.lineType === 'SPLIT' && Array.isArray(selectedPayload?.content)) {
            const groupKey = next.splitGroup || next.lineId;
            const splitTargets = step.nextTasks.filter((candidate) =>
              candidate.lineType === 'SPLIT' && (candidate.splitGroup || candidate.lineId) === groupKey
            );

            if (splitTargets.length > 1) {
              if (processedSplitGroups.has(groupKey)) continue;
              processedSplitGroups.add(groupKey);

              const splitPayloads = splitPayloadsForLine(finalPayload, next, selectedPayload);
              await logSessionEvent(this.sessionId, 'SPLIT_DISTRIBUTED', {
                splitGroup: groupKey,
                selector: next.payloadSelector ?? null,
                itemCount: splitPayloads.length,
                targetCount: splitTargets.length,
                targetAgentIds: splitTargets.map((target) => target.targetAgentId),
                lineIds: splitTargets.map((target) => target.lineId),
              });

              for (let splitIndex = 0; splitIndex < splitPayloads.length; splitIndex++) {
                const splitPayload = splitPayloads[splitIndex];
                const targetLine = splitTargets[splitIndex % splitTargets.length];
                const branchKey = splitBranchKey(groupKey, splitPayload, targetLine.targetAgentId);
                const childInputPayload = splitPayload.inputPayload ?? selectedPayload;
                const payloadWithMeta = {
                  ...childInputPayload,
                  taskId: task.id,
                  branchKey,
                  splitIndex: splitPayload.splitIndex,
                  splitCount: splitPayload.splitCount,
                  splitGroup: groupKey,
                  assignedTargetIndex: splitIndex % splitTargets.length,
                  assignedTargetCount: splitTargets.length,
                  sourceSelector: splitPayload.sourceSelector,
                  parentStatus: splitPayload.parentStatus,
                };

                await this.orchestrator.executeAgentHop(agent.id, targetLine.targetAgentId, payloadWithMeta as any, workflowId);

                const childTask = await (prisma as any).workflowTask.create({
                  data: {
                    sessionId: this.sessionId,
                    workflowId: workflowId ?? null,
                    agentId: targetLine.targetAgentId,
                    lineId: targetLine.lineId,
                    parentTaskId: task.id,
                    branchKey,
                    splitGroup: groupKey,
                    mergeGroup: targetLine.mergeGroup ?? null,
                    status: 'PENDING',
                    inputPayload: childInputPayload as any,
                  },
                });
                childTasks.push(childTask);
              }

              continue;
            }
          }

          if (next.lineType !== 'SPLIT') {
            selectedPayload = await applyArtifactOperation(next, selectedPayload, {
              sessionId: this.sessionId,
              workflowId: workflowId ?? null,
              sourceAgentId: agent.id,
              targetAgentId: next.targetAgentId,
            });
          }

          const splitPayloads = splitPayloadsForLine(finalPayload, next, selectedPayload);
          if (next.lineType === 'SPLIT' && Array.isArray(selectedPayload?.content)) {
            await logSessionEvent(this.sessionId, 'SPLIT_EXPANDED', {
              lineId: next.lineId,
              splitGroup: next.splitGroup ?? next.lineId,
              selector: next.payloadSelector ?? null,
              itemCount: splitPayloads.length,
              targetAgentId: next.targetAgentId,
            });
          }

          for (const splitPayload of splitPayloads) {
            const branchKey = next.lineType === 'SPLIT'
              ? splitBranchKey(next.splitGroup || next.lineId, splitPayload, next.targetAgentId)
              : task.branchKey || next.mergeGroup || next.lineId;
            const childInputPayload = splitPayload.inputPayload ?? selectedPayload;
            const payloadWithMeta = {
              ...childInputPayload,
              taskId: task.id,
              branchKey,
              splitIndex: splitPayload.splitIndex,
              splitCount: splitPayload.splitCount,
              sourceSelector: splitPayload.sourceSelector,
              parentStatus: splitPayload.parentStatus,
            };

            await this.orchestrator.executeAgentHop(agent.id, next.targetAgentId, payloadWithMeta as any, workflowId);

            const childTask = await (prisma as any).workflowTask.create({
              data: {
                sessionId: this.sessionId,
                workflowId: workflowId ?? null,
                agentId: next.targetAgentId,
                lineId: next.lineId,
                parentTaskId: task.id,
                branchKey,
                splitGroup: next.splitGroup ?? null,
                mergeGroup: next.mergeGroup ?? null,
                status: 'PENDING',
                inputPayload: childInputPayload as any,
              },
            });
            childTasks.push(childTask);
          }
        }

      return {
        turnCount: 1,
        childTasks,
        terminal: step.isWorkflowComplete,
        finalAgentId: agent.id,
        finalPayload,
        finalMessage,
        pausedForHuman,
      };
    } catch (error: any) {
      await (prisma as any).workflowTask.update({
        where: { id: task.id },
        data: { status: 'FAILED', errorMessage: error?.message ?? 'Unknown task failure', completedAt: new Date() },
      });
      throw error;
    }
  }

  private async createHumanWaitTask(input: {
    next: NextTask;
    sourceAgentId: string;
    parentTaskId: string;
    workflowId?: string;
    branchKey?: string | null;
    selectedPayload: any;
  }) {
    const { next, sourceAgentId, parentTaskId, workflowId, branchKey, selectedPayload } = input;
    const humanTask = await (prisma as any).humanTask.create({
      data: {
        title: next.lineName ? `Human input required: ${next.lineName}` : "Human input required",
        description: next.humanInstructions || "Approve this workflow step or respond with prompt instructions for the next AI worker.",
        status: "WAITING_WORKFLOW",
        assigneeHumanAgentId: next.humanAssigneeId ?? null,
        workflowId: workflowId ?? null,
        sessionId: this.sessionId,
        workflowLineId: next.lineId,
        parentWorkflowTaskId: parentTaskId,
        targetAgentId: next.targetAgentId,
        actionType: "RESPOND_OR_APPROVE",
        inputPayload: {
          status: "WAITING_FOR_HUMAN",
          sourceAgentId,
          targetAgentId: next.targetAgentId,
          lineId: next.lineId,
          lineName: next.lineName ?? null,
          branchKey: branchKey ?? null,
          payload: selectedPayload,
        } as any,
      },
    });

    await prisma.centralDataLedger.create({
      data: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        lineId: next.lineId,
        taskId: parentTaskId,
        branchKey: branchKey ?? null,
        agentId: sourceAgentId,
        eventType: ExecutionEventType.TOOL_EXECUTION,
        inputPayload: { selectedPayload, targetAgentId: next.targetAgentId } as any,
        outputPayload: {
          status: "WAITING_FOR_HUMAN",
          humanTaskId: humanTask.id,
          assigneeHumanAgentId: next.humanAssigneeId ?? null,
        } as any,
      },
    });

    await logSessionEvent(this.sessionId, "HUMAN_WAIT_CREATED", {
      humanTaskId: humanTask.id,
      lineId: next.lineId,
      targetAgentId: next.targetAgentId,
      assigneeHumanAgentId: next.humanAssigneeId ?? null,
    });
  }

  public static buildHumanResumePayload(task: any, action: string, prompt?: string) {
    const inputPayload = task.inputPayload || {};
    const previousPayload = inputPayload.payload ?? inputPayload;
    return {
      status: action === "APPROVE" ? "HUMAN_APPROVED" : "HUMAN_RESPONDED",
      humanAction: action,
      humanPrompt: humanPrompt(action, prompt),
      humanTaskId: task.id,
      previousPayload,
    };
  }

  private async releaseMergeIfReady(next: NextTask, completedTask: any, workflowId?: string) {
    const mergeGroup = next.mergeGroup || next.lineId;
    const strategy = normalizeStrategy(next.mergeStrategy);
    const targetAgentId = next.targetAgentId;

    const mergeLineCount = await prisma.orchestrationLine.count({
      where: { workflowId: workflowId ?? undefined, targetAgentId, mergeGroup, lineType: 'MERGE' as any, isActive: true },
    });
    const splitTaskCount = await (prisma as any).workflowTask.count({
      where: { sessionId: this.sessionId, workflowId: workflowId ?? undefined, splitGroup: mergeGroup },
    });
    const requiredCount = strategy === 'WAIT_FOR_ANY'
      ? 1
      : (strategy === 'WAIT_FOR_N'
        ? (next.requiredCount ?? 1)
        : (next.requiredCount ?? (splitTaskCount || mergeLineCount || 1)));

    const gate = await (prisma as any).workflowMergeGate.upsert({
      where: { sessionId_mergeGroup_targetAgentId: { sessionId: this.sessionId, mergeGroup, targetAgentId } },
      create: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        mergeGroup,
        targetAgentId,
        strategy,
        requiredCount,
        status: 'WAITING',
      },
      update: { strategy, requiredCount },
    });

    if (gate.status === 'COMPLETED') return null;

    const completedInputs = await (prisma as any).workflowTask.findMany({
      where: { sessionId: this.sessionId, workflowId: workflowId ?? undefined, mergeGroup, status: 'COMPLETED' },
      orderBy: { completedAt: 'asc' },
    });

    const distinctInputs = new Map<string, any>();
    for (const input of completedInputs) {
      distinctInputs.set(input.branchKey || input.agentId, input);
    }
    const ready = distinctInputs.size >= requiredCount;
    if (!ready) {
      await logSessionEvent(this.sessionId, 'MERGE_WAITING', { mergeGroup, targetAgentId, readyCount: distinctInputs.size, requiredCount });
      return null;
    }

    const mergedPayload: any = {
      status: 'MERGED',
      mergeGroup,
      inputs: {},
      inputList: [],
    };
    for (const input of distinctInputs.values()) {
      const key = input.branchKey || input.agentId;
      mergedPayload.inputs[key] = input.outputPayload;
      mergedPayload.inputList.push({
        key,
        agentId: input.agentId,
        taskId: input.id,
        branchKey: input.branchKey,
        output: input.outputPayload,
      });
    }

    const claimed = await (prisma as any).workflowMergeGate.updateMany({
      where: { id: gate.id, status: 'WAITING' },
      data: { status: 'COMPLETED', inputPayload: mergedPayload as any },
    });
    if (!claimed.count) return null;

    const mergedWithArtifacts = await applyArtifactOperation(next, mergedPayload, {
      sessionId: this.sessionId,
      workflowId: workflowId ?? null,
      targetAgentId,
    });

    await (prisma as any).workflowMergeGate.update({
      where: { id: gate.id },
      data: { inputPayload: mergedWithArtifacts as any },
    });

    await logSessionEvent(this.sessionId, 'MERGE_RELEASED', { mergeGroup, targetAgentId, requiredCount, readyCount: distinctInputs.size });

    return (prisma as any).workflowTask.create({
      data: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        agentId: targetAgentId,
        lineId: next.lineId,
        parentTaskId: completedTask.id,
        branchKey: mergeGroup + ':merged',
        mergeGroup,
        status: 'PENDING',
        inputPayload: mergedWithArtifacts as any,
      },
    });
  }

  public async runDirectTurn(agentName: string, userMessage: string) {
    await logSessionEvent(this.sessionId, "DIRECT_TURN_STARTED", { mode: "direct", agentName, userMessage });
    assertSessionNotCancelled(this.sessionId);
    const agent = await this.factory.createAgentContext(agentName);

    const history = await accumulateSessionHistory(this.sessionId, this.contextMemoryOptions(agent));
    const conversation = [...history, { role: "user", content: userMessage }];
    await this.recordUserMessage(agent.id, userMessage);

    const reply = await this.orchestrator.executeAgentLlmTurn(agent, conversation);

    const result = {
      sessionId: this.sessionId,
      agentId: agent.id,
      message: reply?.content ?? "",
    };

    await logSessionEvent(this.sessionId, "DIRECT_TURN_COMPLETED", result);
    await writeSessionSummary(this.sessionId, {
      status: "completed",
      mode: "direct",
      entryAgent: agentName,
      turns: 1,
      finalAgentId: agent.id,
      finalPayload: { message: result.message },
    });

    return result;
  }

  private contextMemoryOptions(agent: { contextMode?: string | null; contextMaxMessages?: number | null; contextMaxWords?: number | null }): ContextMemoryOptions {
    return {
      contextMode: agent.contextMode ?? null,
      contextMaxMessages: agent.contextMaxMessages ?? null,
      contextMaxWords: agent.contextMaxWords ?? null,
    };
  }

  private async recordUserMessage(agentId: string, userMessage: string, workflowId?: string): Promise<void> {
    await prisma.centralDataLedger.create({
      data: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        agentId,
        eventType: ExecutionEventType.AGENT_HOP,
        inputPayload: {
          description: "User message injected into session",
          userMessage,
        } as any,
        outputPayload: { status: "USER_INPUT" } as any,
      },
    });
    await logSessionEvent(this.sessionId, "USER_MESSAGE", { agentId, workflowId: workflowId ?? null, userMessage });
  }
}
