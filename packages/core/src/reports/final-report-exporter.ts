import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prisma } from "@repo/database";
import { getReportOutputDir } from "../settings/app-settings";
import { sessionLogDir } from "../logging/file-logger";

export interface FinalReportExportInput {
  sessionId: string;
  workflowId?: string | null;
  entryAgentName?: string;
  turns?: number;
  finalAgentId?: string;
  finalMessage?: string;
  finalPayload?: any;
}

function datePart() {
  return new Date().toISOString().slice(0, 10);
}

function safePart(value: any, fallback = "workflow-run") {
  const cleaned = String(value ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
  return cleaned || fallback;
}

function finalText(input: FinalReportExportInput) {
  if (input.finalMessage?.trim()) return input.finalMessage.trim();
  if (typeof input.finalPayload?.raw === "string" && input.finalPayload.raw.trim()) return input.finalPayload.raw.trim();
  if (typeof input.finalPayload?.message === "string" && input.finalPayload.message.trim()) return input.finalPayload.message.trim();
  return JSON.stringify(input.finalPayload ?? {}, null, 2);
}

function tableValue(markdown: string, label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = markdown.match(new RegExp("\\|\\s*" + escaped + "\\s*\\|\\s*([^|\\n]+?)\\s*\\|", "i"));
  return match?.[1]?.trim() || "";
}

function textValue(markdown: string, label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = markdown.match(new RegExp("^\\s*" + escaped + "\\s*:\\s*(.+)$", "im"));
  return match?.[1]?.trim() || "";
}

function inferRunName(markdown: string, input: FinalReportExportInput, workflowName?: string | null) {
  const industry = tableValue(markdown, "Industry") || textValue(markdown, "Industry");
  const geography = tableValue(markdown, "Geography") || textValue(markdown, "Geography");
  const nameParts = [industry, geography].filter(Boolean);
  if (nameParts.length) return nameParts.join(" - ");
  return workflowName || input.entryAgentName || "workflow-run";
}

function looksLikeCsvHeader(line: string) {
  const commaCount = (line.match(/,/g) || []).length;
  return commaCount >= 2 && /^[a-zA-Z0-9_ ,"'-]+$/.test(line) && /company|revenue|rank|segment|name/i.test(line);
}

function extractCsv(markdown: string) {
  const markerMatch = markdown.match(/(?:COMBINED_CSV_OUTPUT|CSV_OUTPUT)\s*:?\s*/i);
  const source = markerMatch ? markdown.slice((markerMatch.index ?? 0) + markerMatch[0].length) : markdown;
  const lines = source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd());

  const startIndex = lines.findIndex((line) => looksLikeCsvHeader(line.replace(/^```csv\s*$/i, "")));
  if (startIndex < 0) return "";

  const csvLines: string[] = [];
  for (let index = startIndex; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line) {
      if (csvLines.length > 1) break;
      continue;
    }
    if (/^```/.test(line)) {
      if (csvLines.length) break;
      continue;
    }
    if (csvLines.length && /^#{1,6}\s+/.test(line)) break;
    if (csvLines.length && /^[A-Z0-9 _/-]{8,}$/.test(line) && !line.includes(",")) break;
    csvLines.push(lines[index]);
  }

  return csvLines.join("\n").trim();
}

function artifactCsvPath(payload: any): string | null {
  const candidates = [
    payload?.final_csv_path,
    payload?.csvPath,
    payload?.artifact?.files?.csv,
    payload?.artifact?.csv,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return null;
}

export async function exportFinalReport(input: FinalReportExportInput) {
  const [workflow, finalAgent] = await Promise.all([
    input.workflowId ? prisma.workflow.findUnique({ where: { id: input.workflowId }, select: { id: true, name: true, mode: true } }) : null,
    input.finalAgentId ? prisma.agentConfig.findUnique({ where: { id: input.finalAgentId }, select: { id: true, name: true, provider: true, model: true } }) : null,
  ]);

  const reportText = finalText(input);
  const root = await getReportOutputDir();
  const runName = inferRunName(reportText, input, workflow?.name);
  const folder = join(root, datePart(), safePart(runName) + " - " + input.sessionId.slice(0, 8));
  const reportPath = join(folder, "final-report.md");
  const csv = extractCsv(reportText);
  const csvPath = join(folder, "combined-output.csv");
  const externalCsvPath = artifactCsvPath(input.finalPayload);
  const finalCsvPath = csv ? csvPath : externalCsvPath;
  const metadataPath = join(folder, "metadata.json");

  await mkdir(folder, { recursive: true });
  await writeFile(reportPath, reportText + "\n", "utf8");
  if (csv) await writeFile(csvPath, csv + "\n", "utf8");

  const metadata = {
    createdAt: new Date().toISOString(),
    sessionId: input.sessionId,
    workflowId: input.workflowId ?? null,
    workflowName: workflow?.name ?? null,
    workflowMode: workflow?.mode ?? null,
    entryAgentName: input.entryAgentName ?? null,
    finalAgentId: input.finalAgentId ?? null,
    finalAgentName: finalAgent?.name ?? null,
    finalAgentProvider: finalAgent?.provider ?? null,
    finalAgentModel: finalAgent?.model ?? null,
    turns: input.turns ?? null,
    sourceLogFolder: sessionLogDir(input.sessionId),
    outputFolder: folder,
    files: {
      finalReport: reportPath,
      combinedCsv: finalCsvPath,
      artifactCsv: externalCsvPath,
      metadata: metadataPath,
    },
  };

  await writeFile(metadataPath, JSON.stringify(metadata, null, 2) + "\n", "utf8");

  return {
    outputFolder: folder,
    reportPath,
    csvPath: finalCsvPath,
    metadataPath,
  };
}
