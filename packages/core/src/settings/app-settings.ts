import { homedir } from "node:os";
import { join } from "node:path";
import { prisma } from "@repo/database";

export const REPORT_OUTPUT_DIR_KEY = "reportOutputDir";
export const OPENAI_MAX_TOOL_ROUNDS_KEY = "openAiMaxToolRounds";
export const DEFAULT_OPENAI_MAX_TOOL_ROUNDS = 8;

export function defaultReportOutputDir() {
  return join(homedir(), "OneDrive", "Documents", "Boardroom Reports");
}

export async function getAppSetting(key: string, fallback = "") {
  const setting = await (prisma as any).appSetting.findUnique({ where: { key } });
  return setting?.value || fallback;
}

export async function setAppSetting(key: string, value: string) {
  const saved = await (prisma as any).appSetting.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  });
  return saved.value;
}

export async function getReportOutputDir() {
  return getAppSetting(REPORT_OUTPUT_DIR_KEY, defaultReportOutputDir());
}

export async function setReportOutputDir(value: string) {
  const trimmed = value.trim();
  return setAppSetting(REPORT_OUTPUT_DIR_KEY, trimmed || defaultReportOutputDir());
}

export function normalizeOpenAiMaxToolRounds(value: string | number | null | undefined) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return DEFAULT_OPENAI_MAX_TOOL_ROUNDS;
  return Math.max(1, Math.min(50, parsed));
}

export async function getOpenAiMaxToolRounds() {
  const value = await getAppSetting(OPENAI_MAX_TOOL_ROUNDS_KEY, String(DEFAULT_OPENAI_MAX_TOOL_ROUNDS));
  return normalizeOpenAiMaxToolRounds(value);
}

export async function setOpenAiMaxToolRounds(value: string | number) {
  const normalized = normalizeOpenAiMaxToolRounds(value);
  return setAppSetting(OPENAI_MAX_TOOL_ROUNDS_KEY, String(normalized));
}
