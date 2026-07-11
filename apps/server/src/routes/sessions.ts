import { Router } from "express";
import { access, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { accumulateSessionHistory, logRoot, sessionLogDir, sessionOutputsDir } from "@repo/core";
import { prisma } from "@repo/database";
import { isSessionRunning, launchRun } from "../run-registry";

export const sessionsRouter = Router();

async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function findSessionFolder(sessionId: string) {
  const direct = sessionLogDir(sessionId);
  if (await exists(direct)) return direct;
  const sessionsRoot = join(logRoot(), "sessions");
  const prefix = "session_" + sessionId.slice(0, 8);
  try {
    const dayFolders = await readdir(sessionsRoot, { withFileTypes: true });
    for (const day of dayFolders) {
      if (!day.isDirectory()) continue;
      const dayPath = join(sessionsRoot, day.name);
      const folders = await readdir(dayPath, { withFileTypes: true });
      const match = folders.find((folder) => folder.isDirectory() && folder.name.startsWith(prefix));
      if (match) return join(dayPath, match.name);
    }
  } catch {
    // Fall through.
  }
  return direct;
}

interface SessionOutputFile {
  name: string;
  type: string;
  group: string;
  path: string;
  relativePath: string;
  bytes: number;
  updatedAt: string;
}

function fileType(name: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".html")) return "html";
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".md")) return "markdown";
  if (lower.endsWith(".mmd")) return "mermaid";
  if (lower.endsWith(".svg")) return "image";
  if (lower.endsWith(".jsx")) return "photoshop-script";
  return "file";
}

async function listFiles(folder: string, label: string, root: string): Promise<SessionOutputFile[]> {
  if (!(await exists(folder))) return [];
  const entries = await readdir(folder, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(folder, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFiles(fullPath, label, root));
      continue;
    }
    if (!entry.isFile()) continue;
    const info = await stat(fullPath);
    files.push({
      name: entry.name,
      type: fileType(entry.name),
      group: label,
      path: fullPath,
      relativePath: fullPath.slice(root.length).replace(/^[/\\]+/, ""),
      bytes: info.size,
      updatedAt: info.mtime.toISOString(),
    });
  }
  return files;
}

/**
 * START A SESSION
 * body: { message: string, mode?: "workflow" | "direct", agent?: string, workflowId?: string, entryNodeId?: string, runtimeMemoryOverride?: object }
 */
sessionsRouter.post("/", (req, res) => {
  const { message, mode = "workflow", agent, workflowId, entryNodeId, runtimeMemoryOverride } = req.body ?? {};

  if (!message || typeof message !== "string") {
    return res.status(400).json({ error: "Field 'message' (string) is required." });
  }
  if (mode !== "workflow" && mode !== "direct") {
    return res.status(400).json({ error: "Field 'mode' must be 'workflow' or 'direct'." });
  }

  const started = launchRun({
    message,
    mode,
    agent,
    workflowId: typeof workflowId === "string" ? workflowId : undefined,
    entryNodeId: typeof entryNodeId === "string" ? entryNodeId : undefined,
    runtimeMemoryOverride: runtimeMemoryOverride && typeof runtimeMemoryOverride === "object" ? runtimeMemoryOverride : undefined,
    runMode: mode,
  });

  return res.status(202).json(started);
});

/**
 * CONTINUE A SESSION
 * body: { message: string, mode?: "workflow" | "direct", agent?: string, workflowId?: string, entryNodeId?: string, runtimeMemoryOverride?: object }
 */
sessionsRouter.post("/:sessionId/message", (req, res) => {
  const { sessionId } = req.params;
  const { message, mode = "workflow", agent, workflowId, entryNodeId, runtimeMemoryOverride } = req.body ?? {};

  if (!message || typeof message !== "string") {
    return res.status(400).json({ error: "Field 'message' (string) is required." });
  }
  if (mode !== "workflow" && mode !== "direct") {
    return res.status(400).json({ error: "Field 'mode' must be 'workflow' or 'direct'." });
  }
  if (isSessionRunning(sessionId)) {
    return res.status(409).json({ error: "Session is still running. Poll /status before sending more." });
  }

  const started = launchRun({
    sessionId,
    message,
    mode,
    agent,
    workflowId: typeof workflowId === "string" ? workflowId : undefined,
    entryNodeId: typeof entryNodeId === "string" ? entryNodeId : undefined,
    runtimeMemoryOverride: runtimeMemoryOverride && typeof runtimeMemoryOverride === "object" ? runtimeMemoryOverride : undefined,
    runMode: mode,
  });

  return res.status(202).json(started);
});

sessionsRouter.get("/:sessionId/history", async (req, res) => {
  const history = await accumulateSessionHistory(req.params.sessionId);
  return res.json({ sessionId: req.params.sessionId, messages: history });
});

sessionsRouter.get("/:sessionId/outputs", async (req, res) => {
  try {
    const { sessionId } = req.params;
    const sessionFolder = await findSessionFolder(sessionId);
    const outputFolder = join(sessionFolder, "outputs");
    const exchangeFolder = join(sessionFolder, "llm-exchanges");
    const [tasks, outputFiles, exchangeFiles] = await Promise.all([
      prisma.workflowTask.findMany({
        where: { sessionId },
        include: { agent: { select: { name: true } } },
        orderBy: { createdAt: "asc" },
      }),
      listFiles(outputFolder, "outputs", sessionFolder),
      listFiles(exchangeFolder, "llm-exchanges", sessionFolder),
    ]);

    const taskOutputs = tasks.map((task, index) => ({
      index: index + 1,
      taskId: task.id,
      agentName: task.agent.name,
      status: task.status,
      branchKey: task.branchKey,
      outputFile: (task.outputPayload as any)?.outputFile ?? null,
      artifact: (task.inputPayload as any)?.artifact ?? (task.outputPayload as any)?.artifact ?? null,
      raw: typeof (task.outputPayload as any)?.raw === "string" ? (task.outputPayload as any).raw : "",
      createdAt: task.createdAt,
      completedAt: task.completedAt,
    }));

    res.json({
      sessionId,
      sessionFolder,
      outputFolder,
      outputs: outputFiles,
      exchanges: exchangeFiles,
      tasks: taskOutputs,
    });
  } catch (error: any) {
    console.error("Failed to load session outputs", error?.message ?? error);
    res.status(503).json({ error: "CashGrab database is not reachable.", outputs: [], exchanges: [], tasks: [] });
  }
});

sessionsRouter.get("/:sessionId/file", async (req, res) => {
  const { sessionId } = req.params;
  const requested = String(req.query.path ?? "");
  if (!requested) return res.status(400).json({ error: "path is required" });
  const sessionFolder = resolve(await findSessionFolder(sessionId));
  const filePath = resolve(requested);
  if (!filePath.startsWith(sessionFolder)) {
    const tasks = await prisma.workflowTask.findMany({ where: { sessionId }, select: { inputPayload: true, outputPayload: true } });
    const allowed = new Set<string>();
    for (const task of tasks) {
      for (const payload of [task.inputPayload as any, task.outputPayload as any]) {
        const files = payload?.artifact?.files || payload?.artifacts?.render_report_pdf?.files || payload?.artifacts?.merge_rows_csv?.files;
        if (!files || typeof files !== "object") continue;
        Object.values(files).forEach((value) => {
          if (typeof value === "string" && value.trim()) allowed.add(resolve(value));
        });
      }
    }
    if (!allowed.has(filePath)) return res.status(403).json({ error: "File is outside this session folder." });
  }
  res.sendFile(filePath);
});

sessionsRouter.get("/:sessionId/status", async (req, res) => {
  const { sessionId } = req.params;

  const lastEvent = await prisma.centralDataLedger.findFirst({
    where: { sessionId },
    orderBy: { timestamp: "desc" },
    select: { eventType: true, agentId: true, timestamp: true, isOverride: true },
  });

  return res.json({
    sessionId,
    running: isSessionRunning(sessionId),
    lastEvent,
  });
});
