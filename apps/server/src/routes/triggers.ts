import { Router } from "express";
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

const triggerTypes = new Set(["MANUAL", "TELEGRAM", "WEBHOOK", "RANDOM_INTERVAL", "SCHEDULED"]);
const triggerStatuses = new Set(["ENABLED", "DISABLED"]);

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
