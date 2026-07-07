import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prisma } from "@repo/database";
import { getReportOutputDir } from "../settings/app-settings";
import { logSessionEvent } from "../logging/file-logger";

export interface ArtifactLineConfig {
  lineId?: string | null;
  lineName?: string | null;
  artifactOperation?: string | null;
  artifactInputType?: string | null;
  artifactSchema?: string | null;
  artifactOutputFormats?: string[] | null;
  artifactDedupeKeys?: string[] | null;
  artifactFileName?: string | null;
}

export interface ArtifactOperationContext {
  sessionId: string;
  workflowId?: string | null;
  sourceAgentId?: string | null;
  targetAgentId?: string | null;
}

const MARKET_DIRECTORY_COLUMNS = [
  "row_type",
  "directory_no",
  "company_name",
  "segment_name",
  "industry",
  "geography",
  "city_or_region",
  "country_hq",
  "year",
  "currency",
  "business_type",
  "business_model",
  "main_products",
  "customer_type",
  "estimated_total_revenue",
  "estimated_cash_revenue",
  "estimated_crypto_revenue",
  "revenue_unit",
  "estimate_quality",
  "website",
  "source_notes",
  "confidence_notes",
  "source_agent",
  "source_batch",
  "source_task",
];

function datePart() {
  return new Date().toISOString().slice(0, 10);
}

function safePart(value: any, fallback = "artifact") {
  const cleaned = String(value ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
  return cleaned || fallback;
}

function normalizeOperation(value?: string | null) {
  const op = String(value ?? "").trim().toUpperCase();
  return op && op !== "NONE" ? op : "";
}

function normalizeInputType(value?: string | null) {
  const type = String(value ?? "AUTO").trim().toUpperCase();
  return type || "AUTO";
}

function csvEscape(value: any) {
  const text = value === undefined || value === null ? "" : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function pdfEscape(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function textFromPayload(payload: any) {
  const strings = collectStrings(payload);
  return strings[0] || (typeof payload === "string" ? payload : JSON.stringify(payload ?? {}, null, 2));
}

function markdownToPlainLines(markdown: string) {
  return markdown
    .replace(/\r\n/g, "\n")
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-z]*|```/gi, ""))
    .split("\n")
    .flatMap((line) => {
      const cleaned = line
        .replace(/^#{1,6}\s*/, "")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/\*(.*?)\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/^\s*[-*]\s+/, "  - ")
        .trimEnd();
      if (cleaned.length <= 96) return [cleaned];
      const chunks: string[] = [];
      for (let index = 0; index < cleaned.length; index += 96) chunks.push(cleaned.slice(index, index + 96));
      return chunks;
    });
}

function simplePdfBuffer(title: string, markdown: string) {
  const lines = [title, "", ...markdownToPlainLines(markdown)].slice(0, 260);
  const contentLines = ["BT", "/F1 10 Tf", "50 780 Td", "14 TL"];
  for (const line of lines) {
    contentLines.push("(" + pdfEscape(line || " ") + ") Tj", "T*");
  }
  contentLines.push("ET");
  const stream = contentLines.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + Buffer.byteLength(stream, "utf8") + " >>\nstream\n" + stream + "\nendstream",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "utf8"));
    body += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
  });
  const xrefOffset = Buffer.byteLength(body, "utf8");
  body += "xref\n0 " + (objects.length + 1) + "\n";
  body += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) body += String(offset).padStart(10, "0") + " 00000 n \n";
  body += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xrefOffset + "\n%%EOF\n";
  return Buffer.from(body, "utf8");
}

function parseCsvLine(line: string) {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    const next = line[index + 1];
    if (char === '"') {
      if (quoted && next === '"') {
        cell += '"';
        index++;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (char === "," && !quoted) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function looksLikeHeader(line: string) {
  const cells = parseCsvLine(line);
  const joined = cells.join(" ").toLowerCase();
  return cells.length >= 3 && /(company|revenue|segment|name|directory|industry)/.test(joined);
}

function stripFence(value: string) {
  return value.replace(/^```(?:csv|json)?\s*/i, "").replace(/```\s*$/i, "").trim();
}

function extractCsvBlocks(text: string) {
  const blocks: string[] = [];
  const fenced = text.matchAll(/```csv\s*([\s\S]*?)```/gi);
  for (const match of fenced) {
    if (match[1]?.trim()) blocks.push(match[1].trim());
  }

  if (blocks.length) return blocks;

  const marker = text.match(/(?:COMBINED_CSV_OUTPUT|CSV_OUTPUT)\s*:?\s*/i);
  const source = marker ? text.slice((marker.index ?? 0) + marker[0].length) : text;
  const lines = source.replace(/\r\n/g, "\n").split("\n").map((line) => line.trimEnd());
  const start = lines.findIndex((line) => looksLikeHeader(stripFence(line)));
  if (start < 0) return blocks;

  const csvLines: string[] = [];
  for (let index = start; index < lines.length; index++) {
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
  if (csvLines.length) blocks.push(csvLines.join("\n"));
  return blocks;
}

function rowsFromCsvBlock(block: string, sourceMeta: Record<string, any>) {
  const lines = block.replace(/\r\n/g, "\n").split("\n").map((line) => line.trim()).filter(Boolean);
  const headerIndex = lines.findIndex(looksLikeHeader);
  if (headerIndex < 0) return [];
  const headers = parseCsvLine(lines[headerIndex]).map((header) => header.trim());
  const rows: Record<string, any>[] = [];
  for (const line of lines.slice(headerIndex + 1)) {
    if (/^```/.test(line)) continue;
    const cells = parseCsvLine(line);
    if (cells.length < 2) continue;
    const row: Record<string, any> = { ...sourceMeta };
    for (let index = 0; index < headers.length; index++) {
      row[headers[index]] = cells[index] ?? "";
    }
    rows.push(row);
  }
  return rows;
}

function collectStrings(value: any, output: string[] = []) {
  if (typeof value === "string") {
    if (value.trim()) output.push(value);
    return output;
  }
  if (!value || typeof value !== "object") return output;
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, output);
    return output;
  }
  for (const key of ["raw", "content", "message", "text", "output"]) {
    if (typeof value[key] === "string" && value[key].trim()) output.push(value[key]);
  }
  for (const [key, child] of Object.entries(value)) {
    if (["raw", "content", "message", "text", "output"].includes(key)) continue;
    collectStrings(child, output);
  }
  return output;
}

function collectJsonRows(value: any, sourceMeta: Record<string, any>, rows: Record<string, any>[] = []) {
  if (!value || typeof value !== "object") return rows;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === "object" && !Array.isArray(item)) rows.push({ ...sourceMeta, ...item });
      else collectJsonRows(item, sourceMeta, rows);
    }
    return rows;
  }
  for (const key of ["directory_rows", "rows", "companies", "worker_payloads", "inputList"]) {
    if (Array.isArray(value[key])) collectJsonRows(value[key], sourceMeta, rows);
  }
  return rows;
}

function collectRows(payload: any, inputType: string) {
  const rows: Record<string, any>[] = [];
  const items = Array.isArray(payload?.inputList) ? payload.inputList : [{ output: payload }];
  for (const item of items) {
    const sourceMeta = {
      source_agent: item?.agentId ?? "",
      source_task: item?.taskId ?? "",
      source_batch: item?.branchKey ?? item?.key ?? "",
    };
    if (inputType === "AUTO" || inputType === "JSON_ARRAY") {
      collectJsonRows(item?.output ?? item, sourceMeta, rows);
    }
    if (inputType === "AUTO" || inputType === "CSV_BLOCKS") {
      const strings = collectStrings(item?.output ?? item);
      for (const text of strings) {
        for (const block of extractCsvBlocks(text)) {
          rows.push(...rowsFromCsvBlock(block, sourceMeta));
        }
      }
    }
  }
  return rows;
}

function canonicalKey(value: any) {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function dedupeRows(rows: Record<string, any>[], keys: string[]) {
  const cleanKeys = keys.map((key) => key.trim()).filter(Boolean);
  if (!cleanKeys.length) return rows;
  const seen = new Set<string>();
  const deduped: Record<string, any>[] = [];
  for (const row of rows) {
    const key = cleanKeys.map((field) => canonicalKey(row[field])).join("||");
    if (!key.replace(/\|/g, "")) {
      deduped.push(row);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }
  return deduped;
}

function normalizeRows(rows: Record<string, any>[], schema?: string | null) {
  if (String(schema ?? "").toLowerCase() !== "market_directory") return rows;
  return rows.map((row) => ({
    ...row,
    currency: row.currency || "USD",
    revenue_unit: "USD",
  }));
}

function headersForRows(rows: Record<string, any>[], schema?: string | null) {
  const seen = new Set<string>();
  const headers: string[] = [];
  const add = (key: string) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    headers.push(key);
  };
  if (String(schema ?? "").toLowerCase() === "market_directory") {
    MARKET_DIRECTORY_COLUMNS.forEach(add);
  }
  for (const row of rows) {
    Object.keys(row).forEach(add);
  }
  return headers;
}

function rowsToCsv(rows: Record<string, any>[], schema?: string | null) {
  const headers = headersForRows(rows, schema);
  return [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => headers.map((header) => csvEscape(row[header])).join(",")),
  ].join("\n");
}

async function artifactFolder(sessionId: string, workflowId?: string | null) {
  const workflow = workflowId
    ? await prisma.workflow.findUnique({ where: { id: workflowId }, select: { name: true } })
    : null;
  const root = await getReportOutputDir();
  const folder = join(root, datePart(), safePart(workflow?.name ?? "workflow-run") + " - " + sessionId.slice(0, 8), "artifacts");
  await mkdir(folder, { recursive: true });
  return folder;
}

export async function applyArtifactOperation(
  line: ArtifactLineConfig,
  payload: any,
  context: ArtifactOperationContext
) {
  const operation = normalizeOperation(line.artifactOperation);
  if (!operation) return payload;

  const outputFormats = (line.artifactOutputFormats || []).map((item) => String(item).trim().toLowerCase()).filter(Boolean);
  const wantsCsv = !outputFormats.length || outputFormats.includes("csv");
  const inputType = normalizeInputType(line.artifactInputType);

  if (operation === "RENDER_REPORT_PDF") {
    const folder = await artifactFolder(context.sessionId, context.workflowId);
    const baseName = safePart(line.artifactFileName || line.artifactSchema || "report", "report").replace(/\.(md|pdf)$/i, "");
    const reportText = textFromPayload(payload);
    const mdPath = join(folder, baseName + ".md");
    const pdfPath = join(folder, baseName + ".pdf");
    await writeFile(mdPath, reportText.endsWith("\n") ? reportText : reportText + "\n", "utf8");
    await writeFile(pdfPath, simplePdfBuffer(baseName, reportText));
    const artifact = {
      operation,
      inputType,
      schema: line.artifactSchema ?? null,
      rowCount: 0,
      files: { markdown: mdPath, pdf: pdfPath },
      outputFolder: folder,
      lineId: line.lineId ?? null,
      lineName: line.lineName ?? null,
    };
    await logSessionEvent(context.sessionId, "ARTIFACT_OPERATION_COMPLETED", artifact);
    return {
      ...(payload && typeof payload === "object" && !Array.isArray(payload) ? payload : { content: payload }),
      artifacts: {
        ...((payload && typeof payload === "object" && !Array.isArray(payload) ? payload.artifacts : null) || {}),
        [operation.toLowerCase()]: artifact,
      },
      artifact,
    };
  }

  if (!["EXTRACT_ROWS_CSV", "MERGE_ROWS_CSV"].includes(operation)) {
    await logSessionEvent(context.sessionId, "ARTIFACT_OPERATION_SKIPPED", {
      lineId: line.lineId ?? null,
      operation,
      reason: "Operation is not implemented yet.",
    });
    return payload;
  }

  const collectedRows = collectRows(payload, inputType);
  const rows = normalizeRows(dedupeRows(collectedRows, line.artifactDedupeKeys || []), line.artifactSchema);
  const folder = await artifactFolder(context.sessionId, context.workflowId);
  const baseName = safePart(line.artifactFileName || line.artifactSchema || operation.toLowerCase(), "artifact");
  const files: Record<string, string | null> = { csv: null };

  if (wantsCsv) {
    const csvPath = join(folder, baseName.toLowerCase().endsWith(".csv") ? baseName : baseName + ".csv");
    await writeFile(csvPath, rowsToCsv(rows, line.artifactSchema) + "\n", "utf8");
    files.csv = csvPath;
  }

  const artifact = {
    operation,
    inputType,
    schema: line.artifactSchema ?? null,
    rowCount: rows.length,
    files,
    outputFolder: folder,
    lineId: line.lineId ?? null,
    lineName: line.lineName ?? null,
  };

  await logSessionEvent(context.sessionId, "ARTIFACT_OPERATION_COMPLETED", artifact);

  return {
    ...(payload && typeof payload === "object" && !Array.isArray(payload) ? payload : { content: payload }),
    artifacts: {
      ...((payload && typeof payload === "object" && !Array.isArray(payload) ? payload.artifacts : null) || {}),
      [operation.toLowerCase()]: artifact,
    },
    artifact,
  };
}
