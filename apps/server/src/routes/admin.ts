import { Router } from "express";
import { spawn } from "node:child_process";
import { access, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { prisma, ModelProvider, WorkflowMode, WorkflowNodeType } from "@repo/database";
import { BOARDROOM_TOOLS, DEFAULT_OPENAI_MAX_TOOL_ROUNDS, defaultReportOutputDir, getOpenAiMaxToolRounds, getReportOutputDir, logAppEvent, logRoot, sessionLogDir, setOpenAiMaxToolRounds, setReportOutputDir } from "@repo/core";

export const adminRouter = Router();

const providers = new Set(Object.values(ModelProvider));
const workflowModes = new Set(Object.values(WorkflowMode));
const nodeTypes = new Set(Object.values(WorkflowNodeType));
const operators = new Set(["ALWAYS", "EQUALS", "GREATER_THAN", "CONTAINS"]);
const lineTypes = new Set(["NORMAL", "SPLIT", "MERGE", "HUMAN_WAIT", "RETRY", "FALLBACK"]);
const payloadModes = new Set(["FULL_OUTPUT", "SELECT_PATH", "TEMPLATE", "WAKE_ONLY"]);
const mergeStrategies = new Set(["WAIT_FOR_ALL", "WAIT_FOR_ANY", "WAIT_FOR_N"]);
const artifactOperations = new Set(["", "NONE", "EXTRACT_ROWS_CSV", "MERGE_ROWS_CSV", "RENDER_REPORT_PDF"]);
const artifactInputTypes = new Set(["", "AUTO", "CSV_BLOCKS", "JSON_ARRAY", "TEXT"]);
const alwaysRule = { field: "output", operator: "ALWAYS", value: "ANY_OUTPUT" };
const organizationTypes = ["HOLDING_COMPANY", "COMPANY", "UNIT", "TEAM"];
const WORKFLOW_CONFIG_START = "<!-- CASHGRAB_WORKFLOW_CONFIG";
const WORKFLOW_CONFIG_END = "CASHGRAB_WORKFLOW_CONFIG -->";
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

function withWorkflowConfig(description: string | null | undefined, patch: Record<string, any>) {
  const baseDescription = stripWorkflowConfig(description);
  const current = extractWorkflowConfig(description);
  const next = { ...current, ...patch };
  for (const key of Object.keys(next)) {
    if (next[key] === undefined || next[key] === null || next[key] === "") delete next[key];
  }
  const configBlock = Object.keys(next).length
    ? "\n\n" + WORKFLOW_CONFIG_START + "\n" + JSON.stringify(next, null, 2) + "\n" + WORKFLOW_CONFIG_END
    : "";
  return baseDescription + configBlock;
}

function workflowResponse(workflow: any) {
  const config = extractWorkflowConfig(workflow.description);
  return {
    ...workflow,
    description: stripWorkflowConfig(workflow.description),
    workingDirectory: typeof config.workingDirectory === "string" ? config.workingDirectory : "",
  };
}

function openFolder(folderPath: string) {
  if (process.platform === "win32") {
    const child = spawn("explorer.exe", [folderPath], { detached: true, stdio: "ignore" });
    child.unref();
    return;
  }
  if (process.platform === "darwin") {
    const child = spawn("open", [folderPath], { detached: true, stdio: "ignore" });
    child.unref();
    return;
  }
  const child = spawn("xdg-open", [folderPath], { detached: true, stdio: "ignore" });
  child.unref();
}

async function pathExists(folderPath: string) {
  try {
    await access(folderPath);
    return true;
  } catch {
    return false;
  }
}

async function findSessionLogFolder(sessionId: string) {
  const directPath = sessionLogDir(sessionId);
  if (await pathExists(directPath)) return directPath;

  const sessionsRoot = join(logRoot(), "sessions");
  const sessionPrefix = "session_" + sessionId.slice(0, 8);

  try {
    const dayFolders = await readdir(sessionsRoot, { withFileTypes: true });
    for (const dayFolder of dayFolders) {
      if (!dayFolder.isDirectory()) continue;
      const dayPath = join(sessionsRoot, dayFolder.name);
      const sessionFolders = await readdir(dayPath, { withFileTypes: true });
      const match = sessionFolders.find((folder) => folder.isDirectory() && folder.name.startsWith(sessionPrefix));
      if (match) return join(dayPath, match.name);
    }
  } catch {
    // Fall back to today's expected session folder below.
  }

  await mkdir(directPath, { recursive: true });
  return directPath;
}

function parseStringArray(value: any): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === "string") return value.split(",").map((item) => item.trim()).filter(Boolean);
  return [];
}

function parseNullableJson(value: any, fieldName: string): any {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "object") return value;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      throw new Error(fieldName + " must be valid JSON.");
    }
  }
  throw new Error(fieldName + " must be a JSON object or null.");
}

function parseOptionalInt(value: any, fieldName: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(fieldName + " must be a positive integer.");
  return parsed;
}

function parseOptionalNonNegativeInt(value: any, fieldName: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error(fieldName + " must be zero or a positive integer.");
  return parsed;
}

function parseOptionalWholeNumber(value: any, fieldName: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new Error(fieldName + " must be an integer.");
  return parsed;
}

function parseOptionalFloat(value: any, fieldName: string, min: number, max: number): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new Error(fieldName + " must be between " + min + " and " + max + ".");
  return parsed;
}

function parseOptionalBoolean(value: any): boolean | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return Boolean(value);
}

function normalizeRule(rule: any) {
  const rules = Array.isArray(rule) ? rule : [rule];
  return rules.map((condition) => {
    if (!condition || typeof condition !== "object" || Array.isArray(condition)) return condition;
    if (condition.operator === "ALWAYS") {
      return { field: "output", operator: "ALWAYS", value: condition.value || "ANY_OUTPUT" };
    }
    return condition;
  });
}

function normalizeOrganizationPath(value: any) {
  if (value === undefined) return undefined;
  if (value === null) return "";
  return String(value)
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" / ");
}

function organizationTypeForDepth(depth: number) {
  return organizationTypes[Math.min(depth, organizationTypes.length - 1)] ?? "UNIT";
}

async function ensureOrganizationUnitPath(pathValue: any) {
  const path = normalizeOrganizationPath(pathValue);
  if (path === undefined) return undefined;
  if (!path) return null;

  const parts = path.split(" / ");
  let parentId: string | null = null;
  let currentPath = "";
  let unit: any = null;

  for (let index = 0; index < parts.length; index += 1) {
    const name = parts[index];
    currentPath = currentPath ? currentPath + " / " + name : name;
    unit = await prisma.organizationUnit.upsert({
      where: { path: currentPath },
      update: { name, type: organizationTypeForDepth(index), parentId },
      create: { name, type: organizationTypeForDepth(index), path: currentPath, parentId },
    });
    parentId = unit.id;
  }

  return unit?.id ?? null;
}

function validateRule(rule: any): string | null {
  const rules = Array.isArray(rule) ? rule : [rule];
  if (!rules.length) return "conditionRule must contain at least one rule.";
  for (const condition of rules) {
    if (!condition || typeof condition !== "object" || Array.isArray(condition)) return "Each rule must be an object.";
    if (!operators.has(condition.operator)) return "Rule operator must be ALWAYS, EQUALS, GREATER_THAN, or CONTAINS.";
    if (condition.operator !== "ALWAYS" && (typeof condition.field !== "string" || !condition.field.trim())) return "Each non-ALWAYS rule needs a field.";
    if (condition.operator !== "ALWAYS" && !("value" in condition)) return "Each non-ALWAYS rule needs a value.";
  }
  return null;
}

function agentPayload(body: any, partial = false) {
  const data: any = {};
  const allowed = [
    "name", "provider", "providerAccountId", "organizationUnitId", "model", "temperature", "topP", "frequencyPenalty", "presencePenalty", "logitBias", "seed",
    "maxTokens", "maxCompletionTokens", "stopSequences", "choiceCount", "responseFormat", "modalities", "audio",
    "stream", "streamOptions", "logprobs", "topLogprobs", "toolChoice", "parallelToolCalls", "reasoningEffort",
    "store", "metadata", "user", "serviceTier", "contextMode", "contextMaxMessages", "contextMaxWords", "systemPrompt", "allowedTools"
  ];
  for (const key of allowed) {
    if (body[key] !== undefined) data[key] = body[key];
  }

  if (!partial || data.name !== undefined) {
    if (typeof data.name !== "string" || !data.name.trim()) throw new Error("Agent name is required.");
    data.name = data.name.trim();
  }
  if (!partial || data.provider !== undefined) {
    if (!providers.has(data.provider)) throw new Error("Invalid provider.");
  }
  if (data.providerAccountId !== undefined) data.providerAccountId = data.providerAccountId || null;
  if (data.organizationUnitId !== undefined) data.organizationUnitId = data.organizationUnitId || null;
  if (!partial || data.model !== undefined) {
    if (typeof data.model !== "string" || !data.model.trim()) throw new Error("Model is required.");
    data.model = data.model.trim();
  }

  if (data.temperature !== undefined) {
    data.temperature = parseOptionalFloat(data.temperature, "Temperature", 0, 2);
    if (data.temperature === null) throw new Error("Temperature is required.");
  }
  if (data.topP !== undefined) data.topP = parseOptionalFloat(data.topP, "Top P", 0, 1);
  if (data.frequencyPenalty !== undefined) data.frequencyPenalty = parseOptionalFloat(data.frequencyPenalty, "Frequency penalty", -2, 2);
  if (data.presencePenalty !== undefined) data.presencePenalty = parseOptionalFloat(data.presencePenalty, "Presence penalty", -2, 2);
  if (data.seed !== undefined) data.seed = parseOptionalWholeNumber(data.seed, "Seed");
  if (data.maxTokens !== undefined) data.maxTokens = parseOptionalInt(data.maxTokens, "Max tokens");
  if (data.maxCompletionTokens !== undefined) data.maxCompletionTokens = parseOptionalInt(data.maxCompletionTokens, "Max completion tokens");
  if (data.choiceCount !== undefined) data.choiceCount = parseOptionalInt(data.choiceCount, "Choices");
  if (data.topLogprobs !== undefined) {
    data.topLogprobs = parseOptionalInt(data.topLogprobs, "Top logprobs");
    if (data.topLogprobs !== null && data.topLogprobs > 20) throw new Error("Top logprobs must be between 1 and 20.");
  }

  for (const key of ["logitBias", "responseFormat", "audio", "streamOptions", "toolChoice", "metadata"]) {
    if (data[key] !== undefined) data[key] = parseNullableJson(data[key], key);
  }
  if (data.stopSequences !== undefined) data.stopSequences = parseStringArray(data.stopSequences).slice(0, 4);
  if (data.modalities !== undefined) data.modalities = parseStringArray(data.modalities);
  if (data.stream !== undefined) data.stream = parseOptionalBoolean(data.stream);
  if (data.logprobs !== undefined) data.logprobs = parseOptionalBoolean(data.logprobs);
  if (data.parallelToolCalls !== undefined) data.parallelToolCalls = parseOptionalBoolean(data.parallelToolCalls);
  if (data.store !== undefined) data.store = parseOptionalBoolean(data.store);
  if (data.reasoningEffort !== undefined) data.reasoningEffort = data.reasoningEffort ? String(data.reasoningEffort) : null;
  if (data.serviceTier !== undefined) data.serviceTier = data.serviceTier ? String(data.serviceTier) : null;
  if (data.contextMode !== undefined) {
    data.contextMode = data.contextMode ? String(data.contextMode).trim().toUpperCase() : null;
    const modes = new Set(["FULL_SESSION", "RECENT_MESSAGES", "TASK_ONLY"]);
    if (data.contextMode && !modes.has(data.contextMode)) throw new Error("Invalid context memory mode.");
  }
  if (data.contextMaxMessages !== undefined) data.contextMaxMessages = parseOptionalNonNegativeInt(data.contextMaxMessages, "Context previous messages");
  if (data.contextMaxWords !== undefined) data.contextMaxWords = parseOptionalInt(data.contextMaxWords, "Context word cap");
  if (data.user !== undefined) data.user = data.user ? String(data.user) : null;
  if (data.systemPrompt !== undefined) data.systemPrompt = String(data.systemPrompt);
  if (data.allowedTools !== undefined) data.allowedTools = parseStringArray(data.allowedTools);
  return data;
}

function workflowPayload(body: any, partial = false, existingDescription?: string | null) {
  const data: any = {};
  const allowed = ["name", "description", "mode", "isActive", "workingDirectory"];
  for (const key of allowed) {
    if (body[key] !== undefined) data[key] = body[key];
  }

  if (!partial || data.name !== undefined) {
    if (typeof data.name !== "string" || !data.name.trim()) throw new Error("Workflow name is required.");
    data.name = data.name.trim();
  }
  if (data.description !== undefined) data.description = String(data.description);
  if (data.workingDirectory !== undefined) {
    const workingDirectory = String(data.workingDirectory || "").trim();
    const descriptionBase = data.description !== undefined ? data.description : existingDescription;
    data.description = withWorkflowConfig(descriptionBase, { workingDirectory });
    delete data.workingDirectory;
  }
  if (!partial || data.mode !== undefined) {
    if (data.mode === undefined) data.mode = WorkflowMode.JOB;
    if (!workflowModes.has(data.mode)) throw new Error("Invalid workflow mode.");
  }
  if (data.isActive !== undefined) data.isActive = Boolean(data.isActive);
  return data;
}

function linePayload(body: any, partial = false) {
  const data: any = {};
  const allowed = ["name", "workflowId", "sourceAgentId", "targetAgentId", "conditionRule", "lineType", "payloadMode", "payloadSelector", "payloadTemplate", "splitGroup", "mergeGroup", "mergeStrategy", "requiredCount", "retryLimit", "retryPrompt", "fallbackOrder", "humanAssigneeId", "humanInstructions", "artifactOperation", "artifactInputType", "artifactSchema", "artifactOutputFormats", "artifactDedupeKeys", "artifactFileName", "isLoopClosing", "priority", "isActive"];
  for (const key of allowed) {
    if (body[key] !== undefined) data[key] = body[key];
  }

  if (!partial || data.name !== undefined) {
    if (typeof data.name !== "string" || !data.name.trim()) throw new Error("Line name is required.");
    data.name = data.name.trim();
  }
  if (!partial || data.workflowId !== undefined) {
    if (typeof data.workflowId !== "string" || !data.workflowId) throw new Error("workflowId is required.");
  }
  if (!partial || data.sourceAgentId !== undefined) {
    if (typeof data.sourceAgentId !== "string" || !data.sourceAgentId) throw new Error("sourceAgentId is required.");
  }
  if (!partial || data.targetAgentId !== undefined) {
    if (typeof data.targetAgentId !== "string" || !data.targetAgentId) throw new Error("targetAgentId is required.");
  }
  if (!partial || data.conditionRule !== undefined) {
    const error = validateRule(data.conditionRule);
    if (error) throw new Error(error);
    data.conditionRule = normalizeRule(data.conditionRule);
    if (!Array.isArray(body.conditionRule)) data.conditionRule = data.conditionRule[0];
  }
  if (data.lineType !== undefined) {
    if (!lineTypes.has(data.lineType)) throw new Error("Invalid line type.");
  }
  if (data.payloadMode !== undefined) {
    if (!payloadModes.has(data.payloadMode)) throw new Error("Invalid payload mode.");
  }
  if (data.mergeStrategy !== undefined && data.mergeStrategy !== null && data.mergeStrategy !== "") {
    if (!mergeStrategies.has(data.mergeStrategy)) throw new Error("Invalid merge strategy.");
  }
  for (const key of ["payloadSelector", "payloadTemplate", "splitGroup", "mergeGroup", "retryPrompt", "humanAssigneeId", "humanInstructions"]) {
    if (data[key] !== undefined) data[key] = data[key] ? String(data[key]) : null;
  }
  if (data.artifactOperation !== undefined) {
    data.artifactOperation = data.artifactOperation ? String(data.artifactOperation).trim().toUpperCase() : null;
    if (data.artifactOperation && !artifactOperations.has(data.artifactOperation)) throw new Error("Invalid artifact operation.");
    if (data.artifactOperation === "NONE") data.artifactOperation = null;
  }
  if (data.artifactInputType !== undefined) {
    data.artifactInputType = data.artifactInputType ? String(data.artifactInputType).trim().toUpperCase() : null;
    if (data.artifactInputType && !artifactInputTypes.has(data.artifactInputType)) throw new Error("Invalid artifact input type.");
  }
  for (const key of ["artifactSchema", "artifactFileName"]) {
    if (data[key] !== undefined) data[key] = data[key] ? String(data[key]).trim() : null;
  }
  if (data.artifactOutputFormats !== undefined) data.artifactOutputFormats = parseStringArray(data.artifactOutputFormats);
  if (data.artifactDedupeKeys !== undefined) data.artifactDedupeKeys = parseStringArray(data.artifactDedupeKeys);
  for (const key of ["requiredCount", "retryLimit", "fallbackOrder"]) {
    if (data[key] !== undefined && data[key] !== null && data[key] !== "") {
      data[key] = Number(data[key]);
      if (!Number.isInteger(data[key]) || data[key] < 0) throw new Error(key + " must be a non-negative integer.");
    } else if (data[key] === "") {
      data[key] = null;
    }
  }
  if (data.lineType === "SPLIT" && !data.splitGroup) throw new Error("SPLIT lines need a splitGroup.");
  if (data.lineType === "MERGE" && !data.mergeGroup) throw new Error("MERGE lines need a mergeGroup.");
  if (data.isLoopClosing !== undefined) data.isLoopClosing = Boolean(data.isLoopClosing);
  if (data.isActive !== undefined) data.isActive = Boolean(data.isActive);
  if (data.priority !== undefined) {
    data.priority = Number(data.priority);
    if (!Number.isInteger(data.priority) || data.priority < 0) throw new Error("Priority must be a non-negative integer.");
  }
  return data;
}

function nodePayload(body: any, partial = false) {
  const data: any = {};
  const allowed = ["workflowId", "key", "name", "nodeType", "agentId", "humanAssigneeId", "connectorId", "config", "positionX", "positionY", "isEntry", "isActive"];
  for (const key of allowed) {
    if (body[key] !== undefined) data[key] = body[key];
  }

  if (!partial || data.workflowId !== undefined) {
    if (typeof data.workflowId !== "string" || !data.workflowId) throw new Error("workflowId is required.");
  }
  if (!partial || data.key !== undefined) {
    if (typeof data.key !== "string" || !data.key.trim()) throw new Error("Node key is required.");
    data.key = data.key.trim();
  }
  if (!partial || data.name !== undefined) {
    if (typeof data.name !== "string" || !data.name.trim()) throw new Error("Node name is required.");
    data.name = data.name.trim();
  }
  if (data.nodeType !== undefined) {
    data.nodeType = String(data.nodeType).trim().toUpperCase();
    if (!nodeTypes.has(data.nodeType)) throw new Error("Invalid node type.");
  }
  for (const key of ["agentId", "humanAssigneeId", "connectorId"]) {
    if (data[key] !== undefined) data[key] = data[key] ? String(data[key]) : null;
  }
  if (data.config !== undefined) data.config = parseNullableJson(data.config, "config");
  for (const key of ["positionX", "positionY"]) {
    if (data[key] !== undefined) {
      const parsed = Number(data[key]);
      if (!Number.isInteger(parsed)) throw new Error(key + " must be an integer.");
      data[key] = parsed;
    }
  }
  if (data.isEntry !== undefined) data.isEntry = Boolean(data.isEntry);
  if (data.isActive !== undefined) data.isActive = Boolean(data.isActive);
  return data;
}

function connectionPayload(body: any, partial = false) {
  const data: any = {};
  const allowed = ["workflowId", "name", "sourceNodeId", "targetNodeId", "conditionRule", "payloadMode", "payloadSelector", "payloadTemplate", "config", "priority", "isLoopClosing", "isActive"];
  for (const key of allowed) {
    if (body[key] !== undefined) data[key] = body[key];
  }

  if (!partial || data.workflowId !== undefined) {
    if (typeof data.workflowId !== "string" || !data.workflowId) throw new Error("workflowId is required.");
  }
  if (!partial || data.name !== undefined) {
    if (typeof data.name !== "string" || !data.name.trim()) throw new Error("Connection name is required.");
    data.name = data.name.trim();
  }
  if (!partial || data.sourceNodeId !== undefined) {
    if (typeof data.sourceNodeId !== "string" || !data.sourceNodeId) throw new Error("sourceNodeId is required.");
  }
  if (!partial || data.targetNodeId !== undefined) {
    if (typeof data.targetNodeId !== "string" || !data.targetNodeId) throw new Error("targetNodeId is required.");
  }
  if (!partial || data.conditionRule !== undefined) {
    const error = validateRule(data.conditionRule);
    if (error) throw new Error(error);
    data.conditionRule = normalizeRule(data.conditionRule);
    if (!Array.isArray(body.conditionRule)) data.conditionRule = data.conditionRule[0];
  }
  if (data.payloadMode !== undefined) {
    if (!payloadModes.has(data.payloadMode)) throw new Error("Invalid payload mode.");
  }
  for (const key of ["payloadSelector", "payloadTemplate"]) {
    if (data[key] !== undefined) data[key] = data[key] ? String(data[key]) : null;
  }
  if (data.config !== undefined) data.config = parseNullableJson(data.config, "config");
  if (data.priority !== undefined) {
    data.priority = Number(data.priority);
    if (!Number.isInteger(data.priority) || data.priority < 0) throw new Error("Priority must be a non-negative integer.");
  }
  if (data.isLoopClosing !== undefined) data.isLoopClosing = Boolean(data.isLoopClosing);
  if (data.isActive !== undefined) data.isActive = Boolean(data.isActive);
  return data;
}

function lineSelect() {
  return {
    include: {
      workflow: { select: { id: true, name: true, mode: true, isActive: true } },
      sourceAgent: { select: { id: true, name: true } },
      targetAgent: { select: { id: true, name: true } },
    },
  };
}

function nodeSelect() {
  return {
    include: {
      workflow: { select: { id: true, name: true, mode: true, isActive: true } },
      agent: { select: { id: true, name: true, provider: true, model: true } },
      humanAssignee: { select: { id: true, displayName: true, roleTitle: true, email: true } },
    },
  };
}

function connectionSelect() {
  return {
    include: {
      workflow: { select: { id: true, name: true, mode: true, isActive: true } },
      sourceNode: { select: { id: true, key: true, name: true, nodeType: true } },
      targetNode: { select: { id: true, key: true, name: true, nodeType: true } },
    },
  };
}

function scriptString(value: any, fieldName: string) {
  if (typeof value !== "string" || !value.trim()) throw new Error(fieldName + " is required.");
  return value.trim();
}

function scriptArray(value: any, fieldName: string) {
  if (!Array.isArray(value)) throw new Error(fieldName + " must be an array.");
  return value;
}

function scriptAgentKey(agent: any) {
  return scriptString(agent.key || agent.name, "agent key/name");
}

function resolveScriptAgent(ref: any, agentIds: Map<string, string>, fieldName: string) {
  const key = scriptString(ref, fieldName);
  const id = agentIds.get(key);
  if (!id) throw new Error("Unknown agent reference '" + key + "' in " + fieldName + ".");
  return id;
}

function resolveScriptNode(ref: any, nodeIds: Map<string, string>, fieldName: string) {
  const key = scriptString(ref, fieldName);
  const id = nodeIds.get(key);
  if (!id) throw new Error("Unknown node reference '" + key + "' in " + fieldName + ".");
  return id;
}

function scriptWorkflowPayload(script: any) {
  const workflow = script.workflow && typeof script.workflow === "object" ? script.workflow : script;
  return workflowPayload({
    name: workflow.name,
    description: workflow.description ?? script.description ?? "",
    mode: workflow.mode ?? script.mode ?? WorkflowMode.JOB,
    isActive: workflow.isActive ?? true,
  });
}

function scriptAgentPayload(agent: any, existingAgent: any) {
  const source = { ...agent };
  delete source.key;
  if (!source.name) source.name = agent.key;
  if (!source.model && !existingAgent) throw new Error("Agent '" + source.name + "' needs a model for first-time import.");
  if (!source.provider && !existingAgent) source.provider = ModelProvider.OPENAI;
  if (!source.allowedTools && !existingAgent) source.allowedTools = [];
  return agentPayload(source, !!existingAgent);
}

function scriptLinePayload(line: any, workflowId: string, agentIds: Map<string, string>) {
  return linePayload({
    name: line.name,
    workflowId,
    sourceAgentId: resolveScriptAgent(line.sourceAgent || line.source || line.from, agentIds, "line source/from"),
    targetAgentId: resolveScriptAgent(line.targetAgent || line.target || line.to, agentIds, "line target/to"),
    conditionRule: line.conditionRule || line.rule || alwaysRule,
    lineType: line.lineType || "NORMAL",
    payloadMode: line.payloadMode || "FULL_OUTPUT",
    payloadSelector: line.payloadSelector ?? null,
    payloadTemplate: line.payloadTemplate ?? null,
    splitGroup: line.splitGroup ?? null,
    mergeGroup: line.mergeGroup ?? null,
    mergeStrategy: line.mergeStrategy ?? null,
    requiredCount: line.requiredCount ?? null,
    retryLimit: line.retryLimit ?? null,
    retryPrompt: line.retryPrompt ?? null,
    fallbackOrder: line.fallbackOrder ?? null,
    humanAssigneeId: line.humanAssigneeId ?? null,
    humanInstructions: line.humanInstructions ?? null,
    artifactOperation: line.artifactOperation ?? null,
    artifactInputType: line.artifactInputType ?? null,
    artifactSchema: line.artifactSchema ?? null,
    artifactOutputFormats: line.artifactOutputFormats ?? [],
    artifactDedupeKeys: line.artifactDedupeKeys ?? [],
    artifactFileName: line.artifactFileName ?? null,
    isLoopClosing: line.isLoopClosing ?? false,
    priority: line.priority ?? 1,
    isActive: line.isActive ?? true,
  });
}

function scriptNodePayload(node: any, workflowId: string, agentIds: Map<string, string>) {
  const key = scriptString(node.key || node.name, "node key/name");
  const nodeType = String(node.nodeType || node.type || "AGENT").trim().toUpperCase();
  const agentRef = node.agent || node.agentKey || node.agentName;
  return nodePayload({
    workflowId,
    key,
    name: node.name || key,
    nodeType,
    agentId: agentRef ? resolveScriptAgent(agentRef, agentIds, "node agent") : node.agentId ?? null,
    humanAssigneeId: node.humanAssigneeId ?? node.humanAgentId ?? null,
    connectorId: node.connectorId ?? node.integrationId ?? null,
    config: node.config ?? {},
    positionX: node.positionX ?? node.x ?? 0,
    positionY: node.positionY ?? node.y ?? 0,
    isEntry: node.isEntry ?? false,
    isActive: node.isActive ?? true,
  });
}

function scriptConnectionPayload(connection: any, workflowId: string, nodeIds: Map<string, string>) {
  const sourceNodeId = resolveScriptNode(connection.sourceNode || connection.source || connection.from, nodeIds, "connection source/from");
  const targetNodeId = resolveScriptNode(connection.targetNode || connection.target || connection.to, nodeIds, "connection target/to");
  return connectionPayload({
    workflowId,
    name: connection.name || `${connection.source || connection.from}-to-${connection.target || connection.to}`,
    sourceNodeId,
    targetNodeId,
    conditionRule: connection.conditionRule || connection.rule || alwaysRule,
    payloadMode: connection.payloadMode || "FULL_OUTPUT",
    payloadSelector: connection.payloadSelector ?? null,
    payloadTemplate: connection.payloadTemplate ?? null,
    config: connection.config ?? {},
    priority: connection.priority ?? 1,
    isLoopClosing: connection.isLoopClosing ?? false,
    isActive: connection.isActive ?? true,
  });
}

adminRouter.get("/settings", async (_req, res) => {
  const reportOutputDir = await getReportOutputDir();
  const openAiMaxToolRounds = await getOpenAiMaxToolRounds();
  res.json({
    settings: {
      reportOutputDir,
      defaultReportOutputDir: defaultReportOutputDir(),
      openAiMaxToolRounds,
      defaultOpenAiMaxToolRounds: DEFAULT_OPENAI_MAX_TOOL_ROUNDS,
    },
  });
});

adminRouter.patch("/settings", async (req, res) => {
  try {
    const reportOutputDir = await setReportOutputDir(String(req.body.reportOutputDir ?? ""));
    const openAiMaxToolRounds = await setOpenAiMaxToolRounds(req.body.openAiMaxToolRounds ?? DEFAULT_OPENAI_MAX_TOOL_ROUNDS);
    await logAppEvent("ADMIN_SETTINGS_UPDATED", { reportOutputDir, openAiMaxToolRounds });
    res.json({
      settings: {
        reportOutputDir,
        defaultReportOutputDir: defaultReportOutputDir(),
        openAiMaxToolRounds,
        defaultOpenAiMaxToolRounds: DEFAULT_OPENAI_MAX_TOOL_ROUNDS,
      },
    });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to save settings." });
  }
});

adminRouter.post("/report-folder/open", async (_req, res) => {
  try {
    const reportOutputDir = await getReportOutputDir();
    await mkdir(reportOutputDir, { recursive: true });
    openFolder(reportOutputDir);
    await logAppEvent("ADMIN_REPORT_FOLDER_OPENED", { reportOutputDir });
    res.json({ opened: true, reportOutputDir });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to open report folder." });
  }
});

adminRouter.post("/session-folder/open", async (req, res) => {
  try {
    let sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
    if (!sessionId) {
      const latestSession = await prisma.centralDataLedger.findFirst({
        orderBy: { timestamp: "desc" },
        select: { sessionId: true },
      });
      sessionId = latestSession?.sessionId ?? "";
    }
    if (!sessionId) throw new Error("No session id available to open.");

    const folderPath = await findSessionLogFolder(sessionId);
    openFolder(folderPath);
    await logAppEvent("ADMIN_SESSION_FOLDER_OPENED", { sessionId, folderPath });
    res.json({ opened: true, sessionId, folderPath });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to open session log folder." });
  }
});

adminRouter.post("/script-import", async (req, res) => {
  try {
    const script = req.body?.script && typeof req.body.script === "object" ? req.body.script : req.body;
    const replaceLines = Boolean(req.body?.replaceLines ?? script.replaceLines ?? false);
    const replaceNodes = Boolean(req.body?.replaceNodes ?? script.replaceNodes ?? replaceLines ?? false);
    const agentsInput = scriptArray(script.agents, "agents");
    const hasNodeGraph = Array.isArray(script.nodes) || Array.isArray(script.connections);
    const linesInput = hasNodeGraph ? [] : scriptArray(script.lines || script.orchestrationLines, "lines");
    const nodesInput = hasNodeGraph ? scriptArray(script.nodes || [], "nodes") : [];
    const connectionsInput = hasNodeGraph ? scriptArray(script.connections || [], "connections") : [];
    const workflowData = scriptWorkflowPayload(script);

    const result = await prisma.$transaction(async (tx) => {
      const workflow = await tx.workflow.upsert({
        where: { name: workflowData.name },
        create: workflowData,
        update: workflowData,
      });

      const agentIds = new Map<string, string>();
      const importedAgents = [];
      for (const agent of agentsInput) {
        const key = scriptAgentKey(agent);
        const name = scriptString(agent.name || key, "agent name");
        const existing = await tx.agentConfig.findUnique({ where: { name } });
        const data = scriptAgentPayload({ ...agent, name }, existing);
        const saved = existing
          ? await tx.agentConfig.update({ where: { id: existing.id }, data })
          : await tx.agentConfig.create({ data });
        agentIds.set(key, saved.id);
        agentIds.set(saved.name, saved.id);
        importedAgents.push({ id: saved.id, name: saved.name, created: !existing });
      }

      if (replaceLines) {
        await tx.orchestrationLine.deleteMany({ where: { workflowId: workflow.id } });
      }
      if (replaceNodes) {
        await tx.workflowNodeTask.deleteMany({ where: { workflowId: workflow.id } });
        await tx.workflowConnection.deleteMany({ where: { workflowId: workflow.id } });
        await tx.workflowNode.deleteMany({ where: { workflowId: workflow.id } });
      }

      const importedLines = [];
      for (const line of linesInput) {
        const data = scriptLinePayload(line, workflow.id, agentIds);
        const saved = replaceLines
          ? await tx.orchestrationLine.create({ data, ...lineSelect() })
          : await tx.orchestrationLine.upsert({
              where: {
                workflowId_sourceAgentId_targetAgentId_name: {
                  workflowId: workflow.id,
                  sourceAgentId: data.sourceAgentId,
                  targetAgentId: data.targetAgentId,
                  name: data.name,
                },
              },
              create: data,
              update: data,
              ...lineSelect(),
            });
        importedLines.push({ id: saved.id, name: saved.name, source: saved.sourceAgent.name, target: saved.targetAgent.name, type: saved.lineType });
      }

      const nodeIds = new Map<string, string>();
      const importedNodes = [];
      for (const node of nodesInput) {
        const key = scriptString(node.key || node.name, "node key/name");
        const data = scriptNodePayload({ ...node, key }, workflow.id, agentIds);
        const saved = await tx.workflowNode.upsert({
          where: { workflowId_key: { workflowId: workflow.id, key } },
          create: data,
          update: data,
          ...nodeSelect(),
        });
        nodeIds.set(key, saved.id);
        nodeIds.set(saved.name, saved.id);
        importedNodes.push({ id: saved.id, key: saved.key, name: saved.name, type: saved.nodeType });
      }

      const importedConnections = [];
      for (const connection of connectionsInput) {
        const data = scriptConnectionPayload(connection, workflow.id, nodeIds);
        const saved = await tx.workflowConnection.upsert({
          where: {
            workflowId_sourceNodeId_targetNodeId_name: {
              workflowId: workflow.id,
              sourceNodeId: data.sourceNodeId,
              targetNodeId: data.targetNodeId,
              name: data.name,
            },
          },
          create: data,
          update: data,
          ...connectionSelect(),
        });
        importedConnections.push({
          id: saved.id,
          name: saved.name,
          source: saved.sourceNode.name,
          target: saved.targetNode.name,
        });
      }

      return {
        workflow: { id: workflow.id, name: workflow.name, mode: workflow.mode },
        agents: importedAgents,
        lines: importedLines,
        nodes: importedNodes,
        connections: importedConnections,
        replaceLines,
        replaceNodes,
      };
    });

    await logAppEvent("ADMIN_SCRIPT_IMPORTED", {
      workflowId: result.workflow.id,
      workflowName: result.workflow.name,
      agentCount: result.agents.length,
      lineCount: result.lines.length,
      nodeCount: result.nodes.length,
      connectionCount: result.connections.length,
      replaceLines,
      replaceNodes,
    });
    res.status(201).json({ imported: true, ...result });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to import script." });
  }
});

adminRouter.get("/workflows", async (_req, res) => {
  const workflows = await prisma.workflow.findMany({ orderBy: [{ isActive: "desc" }, { name: "asc" }] });
  res.json({ workflows: workflows.map(workflowResponse) });
});

adminRouter.post("/workflows", async (req, res) => {
  try {
    const workflow = await prisma.workflow.create({ data: workflowPayload(req.body) });
    await logAppEvent("ADMIN_WORKFLOW_CREATED", { workflowId: workflow.id, name: workflow.name });
    res.status(201).json({ workflow: workflowResponse(workflow) });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create workflow." });
  }
});

adminRouter.patch("/workflows/:id", async (req, res) => {
  try {
    const existing = await prisma.workflow.findUnique({ where: { id: req.params.id } });
    const workflow = await prisma.workflow.update({ where: { id: req.params.id }, data: workflowPayload(req.body, true, existing?.description) });
    await logAppEvent("ADMIN_WORKFLOW_UPDATED", { workflowId: workflow.id, name: workflow.name });
    res.json({ workflow: workflowResponse(workflow) });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update workflow." });
  }
});

adminRouter.delete("/workflows/:id", async (req, res) => {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const lines = await tx.orchestrationLine.deleteMany({ where: { workflowId: req.params.id } });
      const workflow = await tx.workflow.delete({ where: { id: req.params.id } });
      return { workflow, lineCount: lines.count };
    });
    await logAppEvent("ADMIN_WORKFLOW_DELETED", { workflowId: req.params.id, name: result.workflow.name, lineCount: result.lineCount });
    res.json({ deleted: true, lineCount: result.lineCount });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to delete workflow." });
  }
});

adminRouter.get("/workflow-nodes", async (req, res) => {
  const workflowId = typeof req.query.workflowId === "string" ? req.query.workflowId : undefined;
  const nodes = await prisma.workflowNode.findMany({
    where: workflowId ? { workflowId } : undefined,
    orderBy: [{ positionY: "asc" }, { positionX: "asc" }, { name: "asc" }],
    ...nodeSelect(),
  });
  res.json({ nodes });
});

adminRouter.post("/workflow-nodes", async (req, res) => {
  try {
    const node = await prisma.workflowNode.create({ data: nodePayload(req.body), ...nodeSelect() });
    await logAppEvent("ADMIN_WORKFLOW_NODE_CREATED", { nodeId: node.id, name: node.name, type: node.nodeType });
    res.status(201).json({ node });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create workflow node." });
  }
});

adminRouter.patch("/workflow-nodes/:id", async (req, res) => {
  try {
    const node = await prisma.workflowNode.update({ where: { id: req.params.id }, data: nodePayload(req.body, true), ...nodeSelect() });
    await logAppEvent("ADMIN_WORKFLOW_NODE_UPDATED", { nodeId: node.id, name: node.name, type: node.nodeType });
    res.json({ node });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update workflow node." });
  }
});

adminRouter.delete("/workflow-nodes/:id", async (req, res) => {
  try {
    await prisma.workflowNode.delete({ where: { id: req.params.id } });
    await logAppEvent("ADMIN_WORKFLOW_NODE_DELETED", { nodeId: req.params.id });
    res.json({ deleted: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to delete workflow node." });
  }
});

adminRouter.get("/workflow-connections", async (req, res) => {
  const workflowId = typeof req.query.workflowId === "string" ? req.query.workflowId : undefined;
  const connections = await prisma.workflowConnection.findMany({
    where: workflowId ? { workflowId } : undefined,
    orderBy: [{ priority: "asc" }, { name: "asc" }],
    ...connectionSelect(),
  });
  res.json({ connections });
});

adminRouter.post("/workflow-connections", async (req, res) => {
  try {
    const connection = await prisma.workflowConnection.create({ data: connectionPayload(req.body), ...connectionSelect() });
    await logAppEvent("ADMIN_WORKFLOW_CONNECTION_CREATED", { connectionId: connection.id, name: connection.name });
    res.status(201).json({ connection });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create workflow connection." });
  }
});

adminRouter.patch("/workflow-connections/:id", async (req, res) => {
  try {
    const connection = await prisma.workflowConnection.update({ where: { id: req.params.id }, data: connectionPayload(req.body, true), ...connectionSelect() });
    await logAppEvent("ADMIN_WORKFLOW_CONNECTION_UPDATED", { connectionId: connection.id, name: connection.name });
    res.json({ connection });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update workflow connection." });
  }
});

adminRouter.delete("/workflow-connections/:id", async (req, res) => {
  try {
    await prisma.workflowConnection.delete({ where: { id: req.params.id } });
    await logAppEvent("ADMIN_WORKFLOW_CONNECTION_DELETED", { connectionId: req.params.id });
    res.json({ deleted: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to delete workflow connection." });
  }
});

adminRouter.get("/agents", async (_req, res) => {
  const agents = await prisma.agentConfig.findMany({ include: { providerAccount: true, organizationUnit: true }, orderBy: { name: "asc" } });
  res.json({ agents });
});

adminRouter.get("/tools", async (_req, res) => {
  res.json({
    tools: BOARDROOM_TOOLS.map((tool) => ({
      id: tool.id,
      label: tool.label,
      description: tool.description,
      parameters: tool.parameters,
    })),
  });
});

adminRouter.post("/agents", async (req, res) => {
  try {
    const data = agentPayload(req.body);
    const organizationUnitId = await ensureOrganizationUnitPath(req.body.organizationPath);
    if (organizationUnitId !== undefined) data.organizationUnitId = organizationUnitId;
    const agent = await prisma.agentConfig.create({ data });
    await logAppEvent("ADMIN_AGENT_CREATED", { agentId: agent.id, name: agent.name });
    res.status(201).json({ agent });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create agent." });
  }
});

adminRouter.patch("/agents/:id", async (req, res) => {
  try {
    const data = agentPayload(req.body, true);
    const organizationUnitId = await ensureOrganizationUnitPath(req.body.organizationPath);
    if (organizationUnitId !== undefined) data.organizationUnitId = organizationUnitId;
    const agent = await prisma.agentConfig.update({ where: { id: req.params.id }, data });
    await logAppEvent("ADMIN_AGENT_UPDATED", { agentId: agent.id, name: agent.name });
    res.json({ agent });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update agent." });
  }
});

adminRouter.delete("/agents/:id", async (req, res) => {
  try {
    await prisma.agentConfig.delete({ where: { id: req.params.id } });
    await logAppEvent("ADMIN_AGENT_DELETED", { agentId: req.params.id });
    res.json({ deleted: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to delete agent. It may still be used by orchestration lines." });
  }
});

adminRouter.get("/orchestration-lines", async (req, res) => {
  const workflowId = typeof req.query.workflowId === "string" ? req.query.workflowId : undefined;
  const lines = await prisma.orchestrationLine.findMany({
    where: workflowId ? { workflowId } : undefined,
    orderBy: [{ priority: "asc" }, { name: "asc" }],
    ...lineSelect(),
  });
  res.json({ lines });
});

adminRouter.post("/orchestration-lines", async (req, res) => {
  try {
    const line = await prisma.orchestrationLine.create({ data: linePayload(req.body), ...lineSelect() });
    await logAppEvent("ADMIN_LINE_CREATED", { lineId: line.id, name: line.name });
    res.status(201).json({ line });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create orchestration line." });
  }
});

adminRouter.patch("/orchestration-lines/:id", async (req, res) => {
  try {
    const line = await prisma.orchestrationLine.update({ where: { id: req.params.id }, data: linePayload(req.body, true), ...lineSelect() });
    await logAppEvent("ADMIN_LINE_UPDATED", { lineId: line.id, name: line.name });
    res.json({ line });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update orchestration line." });
  }
});

adminRouter.delete("/orchestration-lines/:id", async (req, res) => {
  try {
    await prisma.orchestrationLine.delete({ where: { id: req.params.id } });
    await logAppEvent("ADMIN_LINE_DELETED", { lineId: req.params.id });
    res.json({ deleted: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to delete orchestration line." });
  }
});

adminRouter.get("/workflow/validate", async (req, res) => {
  const workflowId = typeof req.query.workflowId === "string" ? req.query.workflowId : undefined;
  const nodes = await prisma.workflowNode.findMany({ where: { isActive: true, ...(workflowId ? { workflowId } : {}) } });
  const connections = await prisma.workflowConnection.findMany({ where: { isActive: true, ...(workflowId ? { workflowId } : {}) } });
  const lines = await prisma.orchestrationLine.findMany({ where: { isActive: true, ...(workflowId ? { workflowId } : {}) }, include: { sourceAgent: true, targetAgent: true } });
  if (nodes.length || !lines.length) {
    const incoming = new Set(connections.map((connection) => connection.targetNodeId));
    const outgoing = new Set(connections.map((connection) => connection.sourceNodeId));
    const entries = nodes.filter((node) => node.isEntry || (outgoing.has(node.id) && !incoming.has(node.id))).map((node) => node.name);
    const terminals = nodes.filter((node) => incoming.has(node.id) && !outgoing.has(node.id)).map((node) => node.name);
    const unwired = nodes.filter((node) => !incoming.has(node.id) && !outgoing.has(node.id)).map((node) => node.name);
    const warnings = [];
    if (!entries.length) warnings.push("No entry node found in this workflow.");
    const errors = [];
    for (const node of nodes) {
      if (node.nodeType === "AGENT" && !node.agentId) errors.push("Agent node missing agent: " + node.name);
      if (node.nodeType === "HUMAN" && !node.humanAssigneeId) warnings.push("Human node is unassigned: " + node.name);
    }
    res.json({ model: "nodes", entries, terminals, unwired, activeNodeCount: nodes.length, activeConnectionCount: connections.length, warnings, errors });
    return;
  }

  const agents = await prisma.agentConfig.findMany();
  const incoming = new Set(lines.map((line) => line.targetAgentId));
  const outgoing = new Set(lines.map((line) => line.sourceAgentId));
  const entries = agents.filter((agent) => outgoing.has(agent.id) && !incoming.has(agent.id)).map((agent) => agent.name);
  const terminals = agents.filter((agent) => incoming.has(agent.id) && !outgoing.has(agent.id)).map((agent) => agent.name);
  const unwired = agents.filter((agent) => !incoming.has(agent.id) && !outgoing.has(agent.id)).map((agent) => agent.name);
  res.json({ model: "legacy-lines", entries, terminals, unwired, activeLineCount: lines.length, warnings: entries.length ? [] : ["No obvious entry agent found in this workflow."] });
});
