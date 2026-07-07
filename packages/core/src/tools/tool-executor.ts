import { Buffer } from "node:buffer";
import { logSessionEvent } from "../logging/file-logger";
import { saveSessionArtifact, SavedArtifact } from "../artifacts/artifact-runtime";
import { boardroomToolById } from "./tool-registry";

export interface ToolExecutionContext {
  sessionId: string;
  agentId?: string | null;
  workflowId?: string | null;
  lineId?: string | null;
  taskId?: string | null;
  branchKey?: string | null;
}

export interface ToolExecutionResult {
  ok: boolean;
  tool: string;
  message: string;
  artifacts: SavedArtifact[];
  data?: any;
}

function safeName(value: any, fallback = "artifact") {
  const cleaned = String(value ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function csvEscape(value: any) {
  const text = value === undefined || value === null ? "" : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function rowsToCsv(rows: Record<string, any>[], columns?: string[]) {
  const discovered = new Set<string>();
  for (const row of rows) Object.keys(row || {}).forEach((key) => discovered.add(key));
  const headers = (columns?.length ? columns : Array.from(discovered)).filter(Boolean);
  return [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => headers.map((header) => csvEscape(row?.[header])).join(",")),
  ].join("\n");
}

function escXml(value: any) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function chartSvg(args: any) {
  const rows = Array.isArray(args.data) ? args.data : [];
  const xKey = args.x_key || Object.keys(rows[0] || {})[0] || "label";
  const yKey = args.y_key || Object.keys(rows[0] || {})[1] || "value";
  const width = 980;
  const height = 560;
  const margin = { top: 70, right: 40, bottom: 90, left: 90 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const values = rows.map((row: any) => Number(row?.[yKey]) || 0);
  const max = Math.max(1, ...values);
  const gap = 12;
  const barWidth = rows.length ? Math.max(10, (plotWidth - gap * (rows.length - 1)) / rows.length) : plotWidth;
  const bars = rows.map((row: any, index: number) => {
    const value = Number(row?.[yKey]) || 0;
    const h = Math.max(1, (value / max) * plotHeight);
    const x = margin.left + index * (barWidth + gap);
    const y = margin.top + plotHeight - h;
    const label = String(row?.[xKey] ?? "Item " + (index + 1));
    return [
      `<rect x="${x}" y="${y}" width="${barWidth}" height="${h}" fill="#2d8cff" stroke="#9cc8ff" />`,
      `<text x="${x + barWidth / 2}" y="${height - 48}" fill="#d7e9ff" font-size="12" text-anchor="middle" transform="rotate(35 ${x + barWidth / 2} ${height - 48})">${escXml(label.slice(0, 26))}</text>`,
      `<text x="${x + barWidth / 2}" y="${y - 6}" fill="#ffffff" font-size="11" text-anchor="middle">${escXml(value.toLocaleString())}</text>`,
    ].join("\n");
  }).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#111" />
  <text x="${margin.left}" y="38" fill="#ffe66d" font-family="Arial" font-size="24" font-weight="700">${escXml(args.title || "Chart")}</text>
  <text x="${margin.left}" y="58" fill="#9fb4c8" font-family="Arial" font-size="13">${escXml(args.chart_type || "bar")} chart / ${escXml(yKey)} by ${escXml(xKey)}</text>
  <line x1="${margin.left}" y1="${margin.top + plotHeight}" x2="${margin.left + plotWidth}" y2="${margin.top + plotHeight}" stroke="#555" />
  <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top + plotHeight}" stroke="#555" />
  ${bars}
</svg>`;
}

function diagramMermaid(args: any) {
  if (args.mermaid) return String(args.mermaid);
  const nodes = Array.isArray(args.nodes) ? args.nodes : [];
  const edges = Array.isArray(args.edges) ? args.edges : [];
  const nodeLines = nodes.map((node: any, index: number) => {
    const id = String(node.id || node.name || "N" + (index + 1)).replace(/[^a-zA-Z0-9_]/g, "_");
    return `  ${id}["${String(node.label || node.name || node.id || id).replace(/"/g, '\\"')}"]`;
  });
  const edgeLines = edges.map((edge: any) => {
    const from = String(edge.from || edge.source || "A").replace(/[^a-zA-Z0-9_]/g, "_");
    const to = String(edge.to || edge.target || "B").replace(/[^a-zA-Z0-9_]/g, "_");
    const label = edge.label ? `|${String(edge.label).replace(/\|/g, "/")}|` : "";
    return `  ${from} -->${label} ${to}`;
  });
  return ["flowchart LR", ...nodeLines, ...edgeLines].join("\n");
}

function textFromSections(args: any) {
  const lines = ["# " + (args.title || "Report"), ""];
  if (args.summary) lines.push(String(args.summary), "");
  for (const section of Array.isArray(args.sections) ? args.sections : []) {
    lines.push("## " + (section.title || section.heading || "Section"), "");
    const body = section.body || section.content || section.text || section.summary || "";
    if (body) lines.push(String(body), "");
    if (Array.isArray(section.bullets)) {
      for (const item of section.bullets) lines.push("- " + String(item));
      lines.push("");
    }
    if (Array.isArray(section.rows)) {
      lines.push(rowsToCsv(section.rows), "");
    }
  }
  return lines.join("\n");
}

function pdfEscape(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrapLine(line: string, width = 95) {
  const chunks: string[] = [];
  let rest = line;
  while (rest.length > width) {
    const at = rest.slice(0, width).lastIndexOf(" ");
    const cut = at > 30 ? at : width;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  chunks.push(rest);
  return chunks;
}

function simplePdfBuffer(title: string, markdown: string) {
  const rawLines = markdown.replace(/\r\n/g, "\n").split("\n").flatMap((line) => wrapLine(line.replace(/^#{1,6}\s*/, "")));
  const pages: string[][] = [];
  for (let index = 0; index < rawLines.length; index += 46) pages.push(rawLines.slice(index, index + 46));
  if (!pages.length) pages.push([title]);

  const objects: string[] = ["<< /Type /Catalog /Pages 2 0 R >>"];
  const pageObjectIds: number[] = [];
  const fontObjectId = 3 + pages.length * 2;
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const pageId = 3 + pageIndex * 2;
    const contentId = pageId + 1;
    pageObjectIds.push(pageId);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObjectId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    const stream = ["BT", "/F1 10 Tf", "50 760 Td", "14 TL", `(${pdfEscape(title)} - page ${pageIndex + 1} of ${pages.length}) Tj`, "T*", "T*"]
      .concat(pages[pageIndex].map((line) => `(${pdfEscape(line || " ")}) Tj\nT*`))
      .concat("ET")
      .join("\n");
    objects.push(`<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`);
  }
  objects.splice(1, 0, `<< /Type /Pages /Kids [${pageObjectIds.map((id) => id + " 0 R").join(" ")}] /Count ${pages.length} >>`);
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, "utf8"));
    body += (index + 1) + " 0 obj\n" + object + "\nendobj\n";
  });
  const xrefOffset = Buffer.byteLength(body, "utf8");
  body += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) body += String(offset).padStart(10, "0") + " 00000 n \n";
  body += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xrefOffset + "\n%%EOF\n";
  return Buffer.from(body, "utf8");
}

const crcTable = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer) {
  let crc = 0 ^ -1;
  for (const byte of buffer) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ -1) >>> 0;
}

function dosDateTime(date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

function zipStore(files: { name: string; content: string | Buffer }[]) {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const { time, day } = dosDateTime();
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const content = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, "utf8");
    const crc = crc32(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, content);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(day, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(content.length, 20);
    header.writeUInt32LE(content.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    offset += local.length + name.length + content.length;
  }
  const centralSize = central.reduce((sum, item) => sum + item.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}

function docxBuffer(title: string, markdown: string) {
  const paragraphs = markdown.replace(/\r\n/g, "\n").split("\n").filter((line) => line.trim()).map((line) =>
    `<w:p><w:r><w:t xml:space="preserve">${escXml(line.replace(/^#{1,6}\s*/, ""))}</w:t></w:r></w:p>`
  ).join("");
  return zipStore([
    { name: "[Content_Types].xml", content: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: "_rels/.rels", content: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>' },
    { name: "word/document.xml", content: `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${escXml(title)}</w:t></w:r></w:p>${paragraphs}<w:sectPr/></w:body></w:document>` },
  ]);
}

async function saveMany(context: ToolExecutionContext, items: { kind: string; title: string; fileName: string; content: string | Buffer; mimeType?: string }[]) {
  const artifacts: SavedArtifact[] = [];
  for (const item of items) {
    artifacts.push(await saveSessionArtifact({ ...context, ...item }));
  }
  return artifacts;
}

export async function executeBoardroomTool(toolName: string, args: any, context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const tool = boardroomToolById(toolName);
  if (!tool) {
    return { ok: false, tool: toolName, message: "Unknown or disabled Boardroom tool.", artifacts: [] };
  }

  await logSessionEvent(context.sessionId, "TOOL_CALL_STARTED", { tool: toolName, args, ...context });

  try {
    const title = safeName(args?.title || args?.prompt || tool.label, tool.id);
    let artifacts: SavedArtifact[] = [];
    let data: any = null;

    if (toolName === "create_table_artifact") {
      const rows = Array.isArray(args.rows) ? args.rows : [];
      const columns = Array.isArray(args.columns) ? args.columns : undefined;
      const csv = rowsToCsv(rows, columns);
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".csv", content: csv + "\n", mimeType: "text/csv" },
        { kind: toolName, title, fileName: title + ".json", content: JSON.stringify({ title, rows, columns }, null, 2), mimeType: "application/json" },
      ]);
      data = { rowCount: rows.length };
    } else if (toolName === "create_chart_artifact") {
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".svg", content: chartSvg(args), mimeType: "image/svg+xml" },
        { kind: toolName, title, fileName: title + ".json", content: JSON.stringify(args, null, 2), mimeType: "application/json" },
      ]);
    } else if (toolName === "create_diagram_artifact") {
      const mermaid = diagramMermaid(args);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="980" height="360"><rect width="100%" height="100%" fill="#111"/><text x="32" y="42" fill="#ffe66d" font-size="24" font-family="Arial">${escXml(title)}</text><foreignObject x="32" y="70" width="916" height="250"><pre xmlns="http://www.w3.org/1999/xhtml" style="color:#d7e9ff;font:14px Consolas,monospace;white-space:pre-wrap">${escXml(mermaid)}</pre></foreignObject></svg>`;
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".mmd", content: mermaid, mimeType: "text/plain" },
        { kind: toolName, title, fileName: title + ".svg", content: svg, mimeType: "image/svg+xml" },
      ]);
    } else if (toolName === "create_pdf_report") {
      const markdown = textFromSections(args);
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".md", content: markdown, mimeType: "text/markdown" },
        { kind: toolName, title, fileName: title + ".pdf", content: simplePdfBuffer(title, markdown), mimeType: "application/pdf" },
      ]);
    } else if (toolName === "create_docx_report") {
      const markdown = textFromSections(args);
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".md", content: markdown, mimeType: "text/markdown" },
        { kind: toolName, title, fileName: title + ".docx", content: docxBuffer(title, markdown), mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
      ]);
    } else if (toolName === "create_xlsx_workbook") {
      const sheets = Array.isArray(args.sheets) ? args.sheets : [];
      const files = sheets.flatMap((sheet: any, index: number) => {
        const sheetName = safeName(sheet.name || sheet.title || "sheet_" + (index + 1));
        return [{ kind: toolName, title: sheetName, fileName: title + "_" + sheetName + ".csv", content: rowsToCsv(Array.isArray(sheet.rows) ? sheet.rows : [], sheet.columns) + "\n", mimeType: "text/csv" }];
      });
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".json", content: JSON.stringify(args, null, 2), mimeType: "application/json" },
        ...files,
      ]);
    } else if (toolName === "create_image_artifact") {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="100%" height="100%" fill="#101010"/><text x="52" y="82" fill="#ffe66d" font-size="32" font-family="Arial" font-weight="700">Image Artifact Request</text><foreignObject x="52" y="130" width="920" height="820"><div xmlns="http://www.w3.org/1999/xhtml" style="color:#e8f4ff;font:24px Arial;line-height:1.45;white-space:pre-wrap">${escXml(args.prompt || "")}</div></foreignObject></svg>`;
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".svg", content: svg, mimeType: "image/svg+xml" },
        { kind: toolName, title, fileName: title + ".json", content: JSON.stringify(args, null, 2), mimeType: "application/json" },
      ]);
    } else if (toolName === "create_photoshop_artifact") {
      const script = `// Boardroom Photoshop package: ${title}\n// Run inside Photoshop ExtendScript after reviewing the layer spec JSON.\nvar doc = app.documents.add(${Number(args.canvas?.width) || 1920}, ${Number(args.canvas?.height) || 1080}, 72, ${JSON.stringify(title)});\n// TODO: Boardroom Photoshop adapter will map layer spec to Photoshop layers.\n`;
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".json", content: JSON.stringify(args, null, 2), mimeType: "application/json" },
        { kind: toolName, title, fileName: title + ".jsx", content: script, mimeType: "text/javascript" },
      ]);
    } else {
      artifacts = await saveMany(context, [
        { kind: toolName, title, fileName: title + ".json", content: JSON.stringify(args, null, 2), mimeType: "application/json" },
      ]);
    }

    const message = "Boardroom created " + artifacts.length + " artifact file(s) for " + toolName + ".";
    const result = { ok: true, tool: toolName, message, artifacts, data };
    await logSessionEvent(context.sessionId, "TOOL_CALL_COMPLETED", { tool: toolName, artifacts, data, ...context });
    return result;
  } catch (error: any) {
    const result = { ok: false, tool: toolName, message: error?.message ?? String(error), artifacts: [] };
    await logSessionEvent(context.sessionId, "TOOL_CALL_FAILED", { tool: toolName, error: result.message, ...context });
    return result;
  }
}
