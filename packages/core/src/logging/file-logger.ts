import { mkdir, appendFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";

export const APP_RUN_ID = makeRunId();
export const DEFAULT_LOG_ROOT = "C:\\CashGrabData\\logs";

function makeRunId() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function datePart() {
  return new Date().toISOString().slice(0, 10);
}

export function logRoot() {
  return process.env.BOARDROOM_LOG_DIR ?? DEFAULT_LOG_ROOT;
}

function sessionDir(sessionId: string) {
  return join(logRoot(), "sessions", datePart(), "session_" + sessionId.slice(0, 8));
}

export function sessionLogDir(sessionId: string) {
  return sessionDir(sessionId);
}

function appRunFile() {
  return join(logRoot(), "app-runs", datePart(), APP_RUN_ID + ".jsonl");
}

function safeFilePart(value: any) {
  return String(value ?? "unknown").replace(/[^a-zA-Z0-9_.-]+/g, "_").slice(0, 80);
}

function llmExchangeDir(sessionId: string) {
  return join(sessionDir(sessionId), "llm-exchanges");
}

function sessionOutputDir(sessionId: string) {
  return join(sessionDir(sessionId), "outputs");
}

export function sessionOutputsDir(sessionId: string) {
  return sessionOutputDir(sessionId);
}

function compact(value: any, depth = 0): any {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 1200 ? value.slice(0, 1200) + "...[truncated " + (value.length - 1200) + " chars]" : value;
  }
  if (typeof value !== "object") return value;
  if (depth >= 4) return "[max-depth]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => compact(item, depth + 1));

  const out: Record<string, any> = {};
  for (const [key, item] of Object.entries(value).slice(0, 40)) {
    out[key] = compact(item, depth + 1);
  }
  return out;
}

function fullLogJson(value: any) {
  const seen = new WeakSet<object>();

  return JSON.stringify(
    value,
    (_key, item) => {
      if (typeof item === "bigint") return item.toString();
      if (typeof item === "function") return "[function]";
      if (item instanceof Error) {
        return {
          name: item.name,
          message: item.message,
          stack: item.stack,
        };
      }
      if (item && typeof item === "object") {
        if (seen.has(item)) return "[circular]";
        seen.add(item);
      }
      return item;
    },
    2
  );
}

function contentHash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function outputExtension(kind: string, content: string) {
  const normalized = kind.toLowerCase();
  if (normalized.includes("csv")) return "csv";
  if (/^\s*[{[]/.test(content)) return "json";
  return "md";
}

async function appendJsonl(filePath: string, event: Record<string, any>) {
  await mkdir(join(filePath, ".."), { recursive: true });
  await appendFile(filePath, JSON.stringify(compact({ timestamp: new Date().toISOString(), ...event })) + "\n", "utf8");
}

export async function logAppEvent(type: string, payload: Record<string, any> = {}) {
  await appendJsonl(appRunFile(), { appRunId: APP_RUN_ID, type, ...payload }).catch(() => undefined);
}

export async function logSessionEvent(sessionId: string, type: string, payload: Record<string, any> = {}) {
  const dir = sessionDir(sessionId);
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  await appendJsonl(join(dir, "timeline.jsonl"), { appRunId: APP_RUN_ID, sessionId, type, ...payload }).catch(() => undefined);
}

export async function writeLlmExchangeLog(
  sessionId: string,
  kind: "request" | "response" | "error",
  payload: Record<string, any>
) {
  const dir = llmExchangeDir(sessionId);
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  const exchangeId = safeFilePart(payload.exchangeId ?? new Date().toISOString());
  const provider = safeFilePart(payload.provider);
  const agentId = safeFilePart(payload.agentId);
  const fileName = [exchangeId, kind, provider, agentId].filter(Boolean).join("_") + ".json";
  const filePath = join(dir, fileName);
  const document = {
    timestamp: new Date().toISOString(),
    appRunId: APP_RUN_ID,
    sessionId,
    kind,
    ...payload,
  };
  await writeFile(filePath, fullLogJson(document), "utf8");
  const logPath = relative(logRoot(), filePath).replace(/\\/g, "/");
  await logSessionEvent(sessionId, kind === "request" ? "LLM_REQUEST_LOGGED" : kind === "response" ? "LLM_RESPONSE_LOGGED" : "LLM_ERROR_LOGGED", {
    exchangeId,
    agentId: payload.agentId ?? null,
    provider: payload.provider ?? null,
    model: payload.model ?? null,
    logPath,
  });
  return { filePath, logPath };
}

export async function writeTaskOutputFile(
  sessionId: string,
  input: {
    turn?: number;
    taskId?: string | null;
    agentName?: string | null;
    branchKey?: string | null;
    kind?: string;
    content: string;
  }
) {
  const content = input.content ?? "";
  if (!content.trim()) return null;

  const dir = sessionOutputDir(sessionId);
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  const prefix = String(input.turn ?? 0).padStart(3, "0");
  const agent = safeFilePart(input.agentName ?? "agent").toLowerCase();
  const task = safeFilePart(String(input.taskId ?? "task").slice(0, 8));
  const ext = outputExtension(input.kind ?? "", content);
  const fileName = [prefix, agent, task].filter(Boolean).join("_") + "." + ext;
  const filePath = join(dir, fileName);
  await writeFile(filePath, content.endsWith("\n") ? content : content + "\n", "utf8");
  const logPath = relative(logRoot(), filePath).replace(/\\/g, "/");
  const result = {
    filePath,
    logPath,
    fileName,
    bytes: Buffer.byteLength(content, "utf8"),
    sha256: contentHash(content),
  };
  await logSessionEvent(sessionId, "TASK_OUTPUT_FILE_WRITTEN", {
    taskId: input.taskId ?? null,
    agentName: input.agentName ?? null,
    branchKey: input.branchKey ?? null,
    kind: input.kind ?? null,
    ...result,
  });
  return result;
}

export async function writeSessionSummary(
  sessionId: string,
  result: {
    status: "completed" | "failed" | "aborted";
    mode?: string;
    workflowId?: string | null;
    entryAgent?: string;
    turns?: number;
    finalAgentId?: string;
    finalPayload?: any;
    error?: string;
  }
) {
  const dir = sessionDir(sessionId);
  await mkdir(dir, { recursive: true }).catch(() => undefined);
  const lines = [
    "# Boardroom Session " + sessionId,
    "",
    "- App run: " + APP_RUN_ID,
    "- Status: " + result.status,
    "- Mode: " + (result.mode ?? "unknown"),
    result.workflowId ? "- Workflow: " + result.workflowId : null,
    "- Entry/direct agent: " + (result.entryAgent ?? "unknown"),
    "- Turns: " + (result.turns ?? "n/a"),
    "- Final agent: " + (result.finalAgentId ?? "n/a"),
    result.error ? "- Error: " + result.error : null,
    "",
    "## Final Payload",
    "~~~json",
    JSON.stringify(compact(result.finalPayload ?? {}), null, 2),
    "~~~",
    "",
    "Detailed event timeline: timeline.jsonl",
    "Full LLM exchange logs: llm-exchanges/",
  ].filter(Boolean);

  await writeFile(join(dir, "summary.md"), lines.join("\n"), "utf8").catch(() => undefined);
}
