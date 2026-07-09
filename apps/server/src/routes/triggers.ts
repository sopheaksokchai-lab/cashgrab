import { Router } from "express";
import { createHash } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  entryAgentNameForTrigger,
  isTelegramUpdateAllowed,
  nextRandomIntervalRun,
  renderTelegramPrompt,
  renderWebhookPrompt,
  sendTelegramMessage,
  verifyWebhookSecret,
  workflowTriggerById,
} from "@repo/core";
import { prisma } from "@repo/database";
import { launchRun } from "../run-registry";

export const triggersRouter = Router();

const triggerTypes = new Set(["MANUAL", "TELEGRAM", "WEBHOOK", "UPLOAD_COMPLETE", "RANDOM_INTERVAL", "SCHEDULED"]);
const triggerStatuses = new Set(["ENABLED", "DISABLED"]);
const tempUploadSuffixes = [".crdownload", ".download", ".part", ".partial", ".tmp"];

function nullableJson(value: any) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "object") return value;
  return JSON.parse(String(value));
}

function triggerPayload(body: any, partial = false) {
  const data: any = {};
  for (const key of ["workflowId", "type", "status", "label", "entryAgentId", "promptTemplate", "config", "nextRunAt"]) {
    if (body[key] !== undefined) data[key] = body[key];
  }
  if (!partial || data.workflowId !== undefined) {
    if (typeof data.workflowId !== "string" || !data.workflowId) throw new Error("workflowId is required.");
  }
  if (!partial || data.type !== undefined) {
    if (!triggerTypes.has(data.type)) throw new Error("Invalid trigger type.");
  }
  if (data.status !== undefined && !triggerStatuses.has(data.status)) throw new Error("Invalid trigger status.");
  if (!partial || data.label !== undefined) {
    if (typeof data.label !== "string" || !data.label.trim()) throw new Error("Trigger label is required.");
    data.label = data.label.trim();
  }
  if (data.entryAgentId !== undefined) data.entryAgentId = data.entryAgentId || null;
  if (data.promptTemplate !== undefined) data.promptTemplate = String(data.promptTemplate ?? "");
  if (data.config !== undefined) data.config = nullableJson(data.config);
  if (data.nextRunAt !== undefined) data.nextRunAt = data.nextRunAt ? new Date(data.nextRunAt) : null;
  return data;
}

async function scanUploadFolder(rootPath: string) {
  const files: Array<{ relativePath: string; size: number; mtimeMs: number }> = [];
  let directoryCount = 0;
  let totalBytes = 0;
  let newestMtimeMs = 0;
  const tempFiles: string[] = [];

  async function walk(currentPath: string, relativeBase = "") {
    const entries = await readdir(currentPath, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = join(currentPath, entry.name);
      const relativePath = relativeBase ? `${relativeBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        directoryCount += 1;
        await walk(absolutePath, relativePath);
        continue;
      }
      if (!entry.isFile()) continue;
      const details = await stat(absolutePath);
      totalBytes += details.size;
      newestMtimeMs = Math.max(newestMtimeMs, details.mtimeMs);
      if (tempUploadSuffixes.some((suffix) => entry.name.toLowerCase().endsWith(suffix))) {
        tempFiles.push(relativePath);
      }
      files.push({ relativePath, size: details.size, mtimeMs: details.mtimeMs });
    }
  }

  await walk(rootPath);
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const signature = createHash("sha256")
    .update(JSON.stringify({ files, directoryCount, totalBytes, newestMtimeMs }))
    .digest("hex");

  return {
    exists: true,
    signature,
    fileCount: files.length,
    directoryCount,
    totalBytes,
    newestMtimeMs,
    tempFiles,
    previewFiles: files.slice(0, 20).map((file) => file.relativePath),
  };
}

async function tryScanUploadFolder(rootPath: string) {
  try {
    return await scanUploadFolder(rootPath);
  } catch (error: any) {
    if (error?.code === "ENOENT") {
      return {
        exists: false,
        signature: "",
        fileCount: 0,
        directoryCount: 0,
        totalBytes: 0,
        newestMtimeMs: 0,
        tempFiles: [],
        previewFiles: [],
      };
    }
    throw error;
  }
}

triggersRouter.get("/", async (req, res) => {
  const workflowId = typeof req.query.workflowId === "string" ? req.query.workflowId : undefined;
  const triggers = await (prisma as any).workflowTrigger.findMany({
    where: workflowId ? { workflowId } : undefined,
    include: { workflow: { select: { id: true, name: true, mode: true } } },
    orderBy: [{ type: "asc" }, { label: "asc" }],
  });
  res.json({ triggers });
});

triggersRouter.post("/", async (req, res) => {
  try {
    const trigger = await (prisma as any).workflowTrigger.create({ data: triggerPayload(req.body) });
    res.status(201).json({ trigger });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create trigger." });
  }
});

triggersRouter.patch("/:id", async (req, res) => {
  try {
    const trigger = await (prisma as any).workflowTrigger.update({ where: { id: req.params.id }, data: triggerPayload(req.body, true) });
    res.json({ trigger });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update trigger." });
  }
});

triggersRouter.delete("/:id", async (req, res) => {
  try {
    await (prisma as any).workflowTrigger.delete({ where: { id: req.params.id } });
    res.json({ deleted: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to delete trigger." });
  }
});

triggersRouter.post("/:id/fire", async (req, res) => {
  const trigger = await workflowTriggerById(req.params.id);
  if (!trigger || trigger.status !== "ENABLED") return res.status(404).json({ error: "Enabled trigger not found." });
  const agent = await entryAgentNameForTrigger(trigger);
  const message = String(req.body?.message || trigger.promptTemplate || "Start workflow.");
  const started = launchRun({ message, mode: "workflow", agent, workflowId: trigger.workflowId, triggerId: trigger.id, runMode: String(trigger.type).toLowerCase() });
  await (prisma as any).workflowTrigger.update({ where: { id: trigger.id }, data: { lastRunAt: new Date() } });
  res.status(202).json(started);
});

triggersRouter.post("/webhook/:id", async (req, res) => {
  const trigger = await workflowTriggerById(req.params.id);
  if (!trigger || trigger.type !== "WEBHOOK" || trigger.status !== "ENABLED") return res.status(404).json({ error: "Enabled webhook trigger not found." });
  const provided = req.header("x-boardroom-secret") || req.query.secret?.toString();
  if (!verifyWebhookSecret(trigger.config, provided)) return res.status(401).json({ error: "Invalid webhook secret." });
  const agent = await entryAgentNameForTrigger(trigger);
  const message = renderWebhookPrompt(trigger.promptTemplate, req.body);
  const started = launchRun({ message, mode: "workflow", agent, workflowId: trigger.workflowId, triggerId: trigger.id, runMode: "webhook" });
  await (prisma as any).workflowTrigger.update({ where: { id: trigger.id }, data: { lastRunAt: new Date() } });
  res.status(202).json(started);
});

triggersRouter.post("/upload-complete/:id", async (req, res) => {
  const trigger = await workflowTriggerById(req.params.id);
  if (!trigger || trigger.type !== "UPLOAD_COMPLETE" || trigger.status !== "ENABLED") return res.status(404).json({ error: "Enabled upload-complete trigger not found." });
  const provided = req.header("x-boardroom-secret") || req.query.secret?.toString();
  if (!verifyWebhookSecret(trigger.config, provided)) return res.status(401).json({ error: "Invalid upload trigger secret." });
  const agent = await entryAgentNameForTrigger(trigger);
  const payload = {
    ...(req.body && typeof req.body === "object" ? req.body : {}),
    uploadComplete: true,
    triggerId: trigger.id,
    workflowId: trigger.workflowId,
    receivedAt: new Date().toISOString(),
  };
  const message = renderWebhookPrompt(trigger.promptTemplate || "Upload complete.\n{{payload}}", payload);
  const started = launchRun({ message, mode: "workflow", agent, workflowId: trigger.workflowId, triggerId: trigger.id, runMode: "upload_complete" });
  await (prisma as any).workflowTrigger.update({ where: { id: trigger.id }, data: { lastRunAt: new Date() } });
  res.status(202).json(started);
});

triggersRouter.post("/telegram/:id", async (req, res) => {
  const trigger = await workflowTriggerById(req.params.id);
  if (!trigger || trigger.type !== "TELEGRAM" || trigger.status !== "ENABLED") return res.status(404).json({ error: "Enabled Telegram trigger not found." });
  if (!isTelegramUpdateAllowed(req.body)) return res.status(403).json({ error: "Telegram chat is not allowed." });
  const agent = await entryAgentNameForTrigger(trigger);
  const message = renderTelegramPrompt(trigger.promptTemplate, req.body);
  const started = launchRun({ message, mode: "workflow", agent, workflowId: trigger.workflowId, triggerId: trigger.id, runMode: "telegram" });
  await (prisma as any).workflowTrigger.update({ where: { id: trigger.id }, data: { lastRunAt: new Date() } });
  res.status(202).json(started);
});

triggersRouter.post("/telegram/send", async (req, res) => {
  try {
    if (!req.body?.chatId || !req.body?.text) return res.status(400).json({ error: "chatId and text are required." });
    const result = await sendTelegramMessage({ chatId: req.body.chatId, text: req.body.text });
    res.json({ sent: true, result });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Telegram send failed." });
  }
});

export async function runDueRandomTriggers() {
  const now = new Date();
  const triggers = await (prisma as any).workflowTrigger.findMany({
    where: { type: "RANDOM_INTERVAL", status: "ENABLED", OR: [{ nextRunAt: null }, { nextRunAt: { lte: now } }] },
  });
  for (const trigger of triggers) {
    const config = trigger.config || {};
    const agent = await entryAgentNameForTrigger(trigger);
    const message = trigger.promptTemplate || config.message || "Start factory workflow.";
    launchRun({ message, mode: "workflow", agent, workflowId: trigger.workflowId, triggerId: trigger.id, runMode: "random_interval" });
    await (prisma as any).workflowTrigger.update({
      where: { id: trigger.id },
      data: {
        lastRunAt: now,
        nextRunAt: nextRandomIntervalRun(config.minMinutes ?? 120, config.maxMinutes ?? 240, now),
      },
    });
  }
}

export async function runUploadCompleteTriggers() {
  const now = new Date();
  const triggers = await (prisma as any).workflowTrigger.findMany({
    where: { type: "UPLOAD_COMPLETE", status: "ENABLED" },
  });

  for (const trigger of triggers) {
    const config = trigger.config || {};
    const uploadPath = String(config.uploadPath || config.watchPath || config.folderPath || "");
    if (!uploadPath) continue;

    const scan = await tryScanUploadFolder(uploadPath);
    const watcher = config.__uploadWatcher || {};
    const nowIso = now.toISOString();
    const requiredStableMs = Number(config.stableSeconds ?? config.stabilitySeconds ?? 10) * 1000;
    const stableSince =
      watcher.signature === scan.signature && watcher.stableSince ? String(watcher.stableSince) : nowIso;

    const nextConfig = {
      ...config,
      __uploadWatcher: {
        ...watcher,
        lastScanAt: nowIso,
        lastStatus: scan.exists ? "scanned" : "missing_folder",
        signature: scan.signature,
        stableSince,
        fileCount: scan.fileCount,
        directoryCount: scan.directoryCount,
        totalBytes: scan.totalBytes,
        newestMtimeMs: scan.newestMtimeMs,
        tempFileCount: scan.tempFiles.length,
        previewFiles: scan.previewFiles,
      },
    };

    await (prisma as any).workflowTrigger.update({
      where: { id: trigger.id },
      data: { config: nextConfig },
    });

    if (!scan.exists || scan.fileCount <= 0 || scan.tempFiles.length > 0) continue;
    if (watcher.lastFiredSignature === scan.signature) continue;
    if (Date.parse(nowIso) - Date.parse(stableSince) < requiredStableMs) continue;

    const agent = await entryAgentNameForTrigger(trigger);
    const payload = {
      uploadComplete: true,
      source: "folder_watch",
      triggerId: trigger.id,
      workflowId: trigger.workflowId,
      uploadPath,
      fileCount: scan.fileCount,
      directoryCount: scan.directoryCount,
      totalBytes: scan.totalBytes,
      signature: scan.signature,
      previewFiles: scan.previewFiles,
      detectedAt: nowIso,
    };
    const message = renderWebhookPrompt(trigger.promptTemplate || "Upload complete.\n{{payload}}", payload);
    launchRun({
      message,
      mode: "workflow",
      agent,
      workflowId: trigger.workflowId,
      triggerId: trigger.id,
      runMode: "upload_complete_watch",
    });

    await (prisma as any).workflowTrigger.update({
      where: { id: trigger.id },
      data: {
        lastRunAt: now,
        config: {
          ...nextConfig,
          __uploadWatcher: {
            ...nextConfig.__uploadWatcher,
            lastStatus: "fired",
            lastFiredAt: nowIso,
            lastFiredSignature: scan.signature,
          },
        },
      },
    });
  }
}
