import { Router } from "express";
import { prisma, ModelProvider } from "@repo/database";
import { logAppEvent } from "@repo/core";

export const providerAccountsRouter = Router();

const providers = new Set(Object.values(ModelProvider));

function nullableInt(value: any) {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new Error("Limit fields must be non-negative integers.");
  return parsed;
}

function accountPayload(body: any, partial = false) {
  const data: any = {};
  for (const key of ["label", "provider", "envKeyName", "baseUrl", "rpmLimit", "inputTpmLimit", "outputTpmLimit", "totalTpmLimit", "maxConcurrent", "priority", "isEnabled"]) {
    if (body[key] !== undefined) data[key] = body[key];
  }

  if (!partial || data.label !== undefined) {
    if (typeof data.label !== "string" || !data.label.trim()) throw new Error("Provider account label is required.");
    data.label = data.label.trim();
  }
  if (!partial || data.provider !== undefined) {
    if (!providers.has(data.provider)) throw new Error("Invalid provider.");
  }
  if (!partial || data.envKeyName !== undefined) {
    if (data.provider === "LOCAL" && !data.envKeyName) data.envKeyName = "OLLAMA_BASE_URL";
    if (typeof data.envKeyName !== "string" || !data.envKeyName.trim()) throw new Error("envKeyName is required.");
    data.envKeyName = data.envKeyName.trim();
  }
  if (data.baseUrl !== undefined) data.baseUrl = data.baseUrl ? String(data.baseUrl).trim() : null;
  for (const key of ["rpmLimit", "inputTpmLimit", "outputTpmLimit", "totalTpmLimit", "maxConcurrent", "priority"]) {
    if (data[key] !== undefined) data[key] = nullableInt(data[key]);
  }
  if (data.isEnabled !== undefined) data.isEnabled = Boolean(data.isEnabled);
  return data;
}

providerAccountsRouter.get("/", async (_req, res) => {
  const accounts = await (prisma as any).providerAccount.findMany({
    orderBy: [{ isEnabled: "desc" }, { provider: "asc" }, { priority: "asc" }, { label: "asc" }],
  });
  res.json({ accounts });
});

providerAccountsRouter.post("/", async (req, res) => {
  try {
    const account = await (prisma as any).providerAccount.create({ data: accountPayload(req.body) });
    await logAppEvent("PROVIDER_ACCOUNT_CREATED", { providerAccountId: account.id, label: account.label });
    res.status(201).json({ account });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create provider account." });
  }
});

providerAccountsRouter.patch("/:id", async (req, res) => {
  try {
    const account = await (prisma as any).providerAccount.update({ where: { id: req.params.id }, data: accountPayload(req.body, true) });
    await logAppEvent("PROVIDER_ACCOUNT_UPDATED", { providerAccountId: account.id, label: account.label });
    res.json({ account });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update provider account." });
  }
});

providerAccountsRouter.delete("/:id", async (req, res) => {
  try {
    await (prisma as any).providerAccount.delete({ where: { id: req.params.id } });
    await logAppEvent("PROVIDER_ACCOUNT_DELETED", { providerAccountId: req.params.id });
    res.json({ deleted: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to delete provider account." });
  }
});
