import { prisma } from "@repo/database";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sessionLogDir } from "../logging/file-logger";

type MergeMode = "concat_arrays" | "group_by_field" | "list_matches" | "first";

export interface SessionFieldCollectorConfig {
  names?: string[];
  fields?: string[];
  source?: {
    scope?: "current_session" | "specific_nodes" | "upstream_nodes" | "previous_node" | "incoming_payload";
    nodeKeys?: string[];
    nodeIds?: string[];
    beforeCurrentTask?: boolean;
    includeFiles?: boolean;
  };
  merge?: MergeMode;
  outputKey?: string;
  includeSource?: boolean;
  maxItems?: number;
  sortBy?: string;
  dedupe?: {
    enabled?: boolean;
    keys?: string[];
    mode?: "exact" | "hash_object";
  };
}

interface CollectorContext {
  sessionId: string;
  workflowId?: string | null;
  currentNodeId?: string | null;
  currentTaskId?: string | null;
  incomingPayload?: any;
}

interface FieldMatch {
  fieldName: string;
  path: string;
  value: any;
  source: Record<string, any>;
}

function normalizeName(value: string) {
  return String(value || "").trim().toLowerCase();
}

function hashValue(value: any) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function parseJsonLike(text: string): any[] {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const candidates = [raw];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const firstObject = raw.indexOf("{");
  const lastObject = raw.lastIndexOf("}");
  if (firstObject >= 0 && lastObject > firstObject) candidates.push(raw.slice(firstObject, lastObject + 1));
  const firstArray = raw.indexOf("[");
  const lastArray = raw.lastIndexOf("]");
  if (firstArray >= 0 && lastArray > firstArray) candidates.push(raw.slice(firstArray, lastArray + 1));

  const parsed: any[] = [];
  for (const candidate of candidates) {
    try {
      parsed.push(JSON.parse(candidate));
    } catch {
      // Ignore non-JSON text.
    }
  }
  return parsed;
}

function collectMatches(value: any, wanted: Set<string>, source: Record<string, any>, path = "$", out: FieldMatch[] = [], depth = 0): FieldMatch[] {
  if (value === null || value === undefined || depth > 12) return out;
  if (typeof value === "string") {
    for (const parsed of parseJsonLike(value)) collectMatches(parsed, wanted, source, path, out, depth + 1);
    return out;
  }
  if (Array.isArray(value)) {
    value.slice(0, 500).forEach((item, index) => collectMatches(item, wanted, source, path + "[" + index + "]", out, depth + 1));
    return out;
  }
  if (typeof value !== "object") return out;

  for (const [key, item] of Object.entries(value)) {
    const itemPath = path + "." + key;
    if (wanted.has(normalizeName(key))) {
      out.push({ fieldName: key, path: itemPath, value: item, source });
    }
    collectMatches(item, wanted, source, itemPath, out, depth + 1);
  }
  return out;
}

function valueItems(match: FieldMatch, includeSource: boolean) {
  const values = Array.isArray(match.value) ? match.value : [match.value];
  return values.map((item) => {
    if (!includeSource || !item || typeof item !== "object" || Array.isArray(item)) return item;
    return {
      ...item,
      _sourceSession: match.source.sessionId ?? null,
      _sourceNode: match.source.nodeName ?? null,
      _sourceNodeKey: match.source.nodeKey ?? null,
      _sourceAgent: match.source.agentName ?? null,
      _sourceTaskId: match.source.taskId ?? null,
      _sourcePath: match.path,
    };
  });
}

function dedupeItems(items: any[], config?: SessionFieldCollectorConfig["dedupe"]) {
  if (!config || config.enabled !== true) return items;
  const seen = new Set<string>();
  const keys = Array.isArray(config.keys) ? config.keys.filter(Boolean) : [];
  return items.filter((item) => {
    const identity = config.mode === "hash_object" || !keys.length
      ? hashValue(item)
      : keys.map((key) => String(item?.[key] ?? "")).join("\u0000");
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function minuteRank(value: any) {
  const minute = String(value?.minute ?? value?.time ?? "");
  const match = minute.match(/^(\d+)(?:\+(\d+))?/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  return Number(match[1]) * 100 + Number(match[2] || 0);
}

function sortItems(items: any[], sortBy?: string) {
  if (!sortBy) return items;
  const key = sortBy === "minute" ? "minute" : sortBy;
  return [...items].sort((a, b) => {
    if (key === "minute") return minuteRank(a) - minuteRank(b);
    return String(a?.[key] ?? "").localeCompare(String(b?.[key] ?? ""), undefined, { numeric: true });
  });
}

function mergeMatches(matches: FieldMatch[], config: SessionFieldCollectorConfig) {
  const merge = (config.merge || "group_by_field") as MergeMode;
  const includeSource = config.includeSource === true;

  if (merge === "first") {
    const first = matches[0];
    return { [config.outputKey || first?.fieldName || "collected"]: first ? first.value : null };
  }

  if (merge === "list_matches") {
    return {
      [config.outputKey || "matches"]: matches.map((match) => ({
        fieldName: match.fieldName,
        path: match.path,
        source: match.source,
        value: match.value,
      })),
    };
  }

  if (merge === "concat_arrays") {
    let items = matches.flatMap((match) => valueItems(match, includeSource));
    items = dedupeItems(sortItems(items, config.sortBy), config.dedupe);
    if (Number.isInteger(config.maxItems) && Number(config.maxItems) >= 0) items = items.slice(0, Number(config.maxItems));
    return { [config.outputKey || matches[0]?.fieldName || "collected"]: items };
  }

  const grouped: Record<string, any[]> = {};
  for (const match of matches) {
    grouped[match.fieldName] ||= [];
    grouped[match.fieldName].push(...valueItems(match, includeSource));
  }
  for (const key of Object.keys(grouped)) {
    grouped[key] = dedupeItems(sortItems(grouped[key], config.sortBy), config.dedupe);
    if (Number.isInteger(config.maxItems) && Number(config.maxItems) >= 0) grouped[key] = grouped[key].slice(0, Number(config.maxItems));
  }
  return config.outputKey ? { [config.outputKey]: grouped } : grouped;
}

async function upstreamNodeIds(workflowId: string, currentNodeId: string) {
  const connections = await (prisma as any).workflowConnection.findMany({
    where: { workflowId, isActive: true },
    select: { sourceNodeId: true, targetNodeId: true },
  });
  const parents = new Map<string, string[]>();
  for (const connection of connections) {
    const list = parents.get(connection.targetNodeId) || [];
    list.push(connection.sourceNodeId);
    parents.set(connection.targetNodeId, list);
  }
  const result = new Set<string>();
  const stack = [...(parents.get(currentNodeId) || [])];
  while (stack.length) {
    const nodeId = stack.pop()!;
    if (result.has(nodeId)) continue;
    result.add(nodeId);
    stack.push(...(parents.get(nodeId) || []));
  }
  return result;
}

async function sourceNodeIds(config: SessionFieldCollectorConfig, context: CollectorContext) {
  const scope = config.source?.scope || "current_session";
  if (scope === "current_session" || scope === "incoming_payload") return null;
  if (scope === "previous_node") {
    if (!context.currentTaskId) return new Set<string>();
    const task = await (prisma as any).workflowNodeTask.findUnique({ where: { id: context.currentTaskId }, select: { parentNodeTaskId: true } });
    if (!task?.parentNodeTaskId) return new Set<string>();
    const parent = await (prisma as any).workflowNodeTask.findUnique({ where: { id: task.parentNodeTaskId }, select: { nodeId: true } });
    return new Set(parent?.nodeId ? [parent.nodeId] : []);
  }
  if (scope === "upstream_nodes") {
    if (!context.workflowId || !context.currentNodeId) return new Set<string>();
    return upstreamNodeIds(context.workflowId, context.currentNodeId);
  }
  const ids = new Set<string>(Array.isArray(config.source?.nodeIds) ? config.source.nodeIds.filter(Boolean) : []);
  const keys = Array.isArray(config.source?.nodeKeys) ? config.source.nodeKeys.filter(Boolean) : [];
  if (keys.length && context.workflowId) {
    const nodes = await (prisma as any).workflowNode.findMany({
      where: { workflowId: context.workflowId, key: { in: keys } },
      select: { id: true },
    });
    nodes.forEach((node: any) => ids.add(node.id));
  }
  return ids;
}

async function currentTaskStartedAt(currentTaskId?: string | null) {
  if (!currentTaskId) return null;
  const task = await (prisma as any).workflowNodeTask.findUnique({ where: { id: currentTaskId }, select: { startedAt: true, createdAt: true } });
  return task?.startedAt || task?.createdAt || null;
}

async function collectFromDatabase(config: SessionFieldCollectorConfig, context: CollectorContext, wanted: Set<string>) {
  const matches: FieldMatch[] = [];
  const nodeIds = await sourceNodeIds(config, context);
  const before = config.source?.beforeCurrentTask === false ? null : await currentTaskStartedAt(context.currentTaskId);
  const taskWhere: any = {
    sessionId: context.sessionId,
    status: "COMPLETED",
  };
  if (context.workflowId) taskWhere.workflowId = context.workflowId;
  if (nodeIds) taskWhere.nodeId = { in: [...nodeIds] };
  if (before) taskWhere.completedAt = { lt: before };

  const nodeTasks = await (prisma as any).workflowNodeTask.findMany({
    where: taskWhere,
    include: { node: { include: { agent: true } } },
    orderBy: { completedAt: "asc" },
    take: 500,
  });

  for (const task of nodeTasks) {
    if (!task.outputPayload) continue;
    collectMatches(task.outputPayload, wanted, {
      sessionId: context.sessionId,
      taskId: task.id,
      nodeId: task.nodeId,
      nodeName: task.node?.name ?? null,
      nodeKey: task.node?.key ?? null,
      agentName: task.node?.agent?.name ?? null,
      sourceType: "workflowNodeTask",
    }, "$.outputPayload", matches);
  }

  if (nodeIds && nodeIds.size) return matches;

  const ledgerWhere: any = { sessionId: context.sessionId };
  if (context.workflowId) ledgerWhere.workflowId = context.workflowId;
  if (before) ledgerWhere.timestamp = { lt: before };
  const ledgerEntries = await prisma.centralDataLedger.findMany({
    where: ledgerWhere,
    orderBy: { timestamp: "asc" },
    take: 500,
  });
  for (const entry of ledgerEntries) {
    collectMatches(entry.outputPayload, wanted, {
      sessionId: context.sessionId,
      taskId: entry.taskId ?? null,
      agentName: entry.agentId ?? null,
      sourceType: "centralDataLedger",
    }, "$.outputPayload", matches);
  }
  return matches;
}

async function collectFromSessionFiles(config: SessionFieldCollectorConfig, context: CollectorContext, wanted: Set<string>) {
  if (config.source?.includeFiles !== true) return [];
  const matches: FieldMatch[] = [];
  const exchangeDir = join(sessionLogDir(context.sessionId), "llm-exchanges");
  try {
    const files = (await readdir(exchangeDir, { withFileTypes: true }))
      .filter((file) => file.isFile() && file.name.endsWith(".json") && file.name.includes("_response_"))
      .slice(-100);
    for (const file of files) {
      const document = JSON.parse(await readFile(join(exchangeDir, file.name), "utf8"));
      collectMatches(document, wanted, {
        sessionId: context.sessionId,
        fileName: file.name,
        agentName: document.agentId ?? null,
        sourceType: "llmExchangeFile",
      }, "$", matches);
    }
  } catch {
    // Session files are optional; database state is the primary source.
  }
  return matches;
}

export async function collectSessionFields(config: SessionFieldCollectorConfig, context: CollectorContext) {
  const names = [...(config.names || []), ...(config.fields || [])].filter(Boolean);
  if (!names.length) return {};
  const wanted = new Set(names.map(normalizeName));
  const sourceScope = config.source?.scope || "current_session";
  const matches: FieldMatch[] = [];

  if (sourceScope === "incoming_payload") {
    collectMatches(context.incomingPayload, wanted, { sessionId: context.sessionId, sourceType: "incomingPayload" }, "$.inputPayload", matches);
  } else {
    matches.push(...await collectFromDatabase(config, context, wanted));
    matches.push(...await collectFromSessionFiles(config, context, wanted));
  }

  return mergeMatches(matches, config);
}
