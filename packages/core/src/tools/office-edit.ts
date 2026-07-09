import { Buffer } from "node:buffer";
import { readFile, mkdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, extname, join, parse } from "node:path";
import { inflateRawSync } from "node:zlib";

export interface OfficeReplacement {
  find: string;
  replace: string;
}

export interface OfficeEditInput {
  filePath: string;
  outputPath?: string;
  title?: string;
  replacements?: OfficeReplacement[];
  paragraphEdits?: IndexedTextEdit[];
  textEdits?: IndexedTextEdit[];
  prependText?: string;
  appendText?: string;
  sheetRenames?: Record<string, string>;
  saveInPlace?: boolean;
  appendCreatedDateToFilename?: boolean;
}

interface ZipEntry {
  name: string;
  content: Buffer;
}

export interface IndexedTextEdit {
  index: number;
  text: string;
}

export interface OfficeVerifyInput {
  originalPath?: string;
  beforePath?: string;
  outputPath?: string;
  afterPath?: string;
  filePath?: string;
}

const OFFICE_MIME: Record<string, string> = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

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

function findEndOfCentralDirectory(buffer: Buffer) {
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65558); offset--) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  throw new Error("Invalid Office package: ZIP directory not found.");
}

function readZip(buffer: Buffer): ZipEntry[] {
  const eocd = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  let cursor = centralOffset;

  for (let index = 0; index < entryCount; index++) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error("Invalid Office package: central directory is corrupt.");
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");

    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("Invalid Office package: local file header is corrupt.");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let content: Buffer;
    if (method === 0) content = Buffer.from(compressed);
    else if (method === 8) content = inflateRawSync(compressed);
    else throw new Error("Unsupported ZIP compression method in Office file: " + method);

    entries.push({ name, content });
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

function escXmlText(value: string) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escXmlAttr(value: string) {
  return escXmlText(value).replace(/"/g, "&quot;");
}

function decodeXmlText(value: string) {
  return String(value ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function replaceAllCount(source: string, find: string, replace: string) {
  if (!find) return { text: source, count: 0 };
  const parts = source.split(find);
  return { text: parts.join(replace), count: parts.length - 1 };
}

function replaceLiteral(source: string, find: string, replace: string) {
  const escapedFind = escXmlText(find);
  const escapedReplace = escXmlText(replace);
  const escaped = replaceAllCount(source, escapedFind, escapedReplace);
  return escaped.count ? escaped : replaceAllCount(source, find, replace);
}

function applyReplacements(xml: string, replacements: OfficeReplacement[] = []) {
  let text = xml;
  let count = 0;
  for (const replacement of replacements) {
    const result = replaceLiteral(text, String(replacement.find ?? ""), String(replacement.replace ?? ""));
    text = result.text;
    count += result.count;
  }
  return { text, count };
}

function defaultOutputPath(filePath: string, suffix = "edited") {
  const parsed = parse(filePath);
  return join(parsed.dir, parsed.name + "." + suffix + parsed.ext);
}

function targetOutputPath(input: OfficeEditInput) {
  if (input.saveInPlace === false && input.outputPath) return input.outputPath;
  return input.filePath;
}

function ddmmyy(value: string | null | undefined) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const year = String(date.getUTCFullYear()).slice(-2);
  return day + month + year;
}

function appendSuffixToFileName(filePath: string, suffix: string) {
  if (!suffix) return filePath;
  const parsed = parse(filePath);
  if (parsed.name.endsWith("_" + suffix)) return filePath;
  return join(parsed.dir, parsed.name + "_" + suffix + parsed.ext);
}

function targetOutputPathWithMetadata(input: OfficeEditInput, metadata?: any) {
  const base = targetOutputPath(input);
  if (!input.appendCreatedDateToFilename) return base;
  return appendSuffixToFileName(base, ddmmyy(metadata?.created));
}

function resultFileName(filePath: string, outputPath?: string) {
  const parsed = parse(outputPath || filePath);
  return parsed.base;
}

function packageResult(input: OfficeEditInput, buffer: Buffer, changes: Record<string, any>, mimeType: string, outputPath?: string) {
  return {
    buffer,
    outputPath,
    fileName: resultFileName(input.filePath, outputPath),
    mimeType,
    bytes: buffer.length,
    sha256: createHash("sha256").update(buffer).digest("hex"),
    changes,
  };
}

async function writeEditedCopy(outputPath: string | undefined, fallbackPath: string, buffer: Buffer) {
  const target = outputPath || fallbackPath;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, buffer);
  return target;
}

async function removeOldWorkingFile(inputPath: string, outputPath: string) {
  if (inputPath === outputPath) return;
  await rm(inputPath, { force: true });
}

function tagText(xml: string, tagName: string) {
  const texts: string[] = [];
  const pattern = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "g");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) texts.push(decodeXmlText(match[1]));
  return texts.join("");
}

function docxParagraphText(paragraphXml: string) {
  return tagText(paragraphXml, "w:t").replace(/\s+/g, " ").trim();
}

function docxParagraph(text: string, originalParagraphXml = "") {
  const pPr = originalParagraphXml.match(/<w:pPr[\s\S]*?<\/w:pPr>/)?.[0] ?? "";
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${escXmlText(text)}</w:t></w:r></w:p>`;
}

function editMap(edits: IndexedTextEdit[] = []) {
  const map = new Map<number, string>();
  for (const edit of edits) {
    const index = Number(edit?.index);
    if (Number.isInteger(index) && index >= 0) map.set(index, String(edit.text ?? ""));
  }
  return map;
}

function applyDocxParagraphEdits(xml: string, edits: IndexedTextEdit[] = [], changes: Record<string, any>) {
  const map = editMap(edits);
  if (!map.size) return xml;
  let textParagraphIndex = 0;
  return xml.replace(/<w:p\b[\s\S]*?<\/w:p>/g, (paragraph) => {
    const currentText = docxParagraphText(paragraph);
    if (!currentText) return paragraph;
    const index = textParagraphIndex++;
    if (!map.has(index)) return paragraph;
    const nextText = map.get(index) ?? "";
    if (nextText === currentText) return paragraph;
    changes.paragraphEdits += 1;
    changes.editedParagraphIndexes.push(index);
    return docxParagraph(nextText, paragraph);
  });
}

function prependDocxParagraph(xml: string, text: string, changes: Record<string, any>) {
  const paragraph = docxParagraph(text);
  changes.prependedText = true;
  if (xml.includes("<w:body>")) return xml.replace("<w:body>", "<w:body>" + paragraph);
  return xml.replace(/<w:body\b[^>]*>/, (body) => body + paragraph);
}

function extractDocxParagraphs(entries: ZipEntry[]) {
  const paragraphs: Array<{ index: number; part: string; text: string }> = [];
  let index = 0;
  for (const entry of entries) {
    if (!/^word\/(document|header\d+|footer\d+)\.xml$/.test(entry.name)) continue;
    const xml = entry.content.toString("utf8");
    for (const match of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)) {
      const text = docxParagraphText(match[0]);
      if (!text) continue;
      paragraphs.push({ index, part: entry.name, text });
      index += 1;
    }
  }
  return paragraphs;
}

function genericTextTagRegex(tagName: string) {
  return new RegExp(`(<${tagName}\\b[^>]*>)([\\s\\S]*?)(<\\/${tagName}>)`, "g");
}

function extractIndexedTextItems(entries: ZipEntry[], partPattern: RegExp, tagName: string) {
  const items: Array<{ index: number; part: string; text: string }> = [];
  let index = 0;
  const regex = genericTextTagRegex(tagName);
  for (const entry of entries) {
    if (!partPattern.test(entry.name)) continue;
    const xml = entry.content.toString("utf8");
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(xml))) {
      const text = decodeXmlText(match[2]).trim();
      if (!text) continue;
      items.push({ index, part: entry.name, text });
      index += 1;
    }
  }
  return items;
}

function applyIndexedTextEdits(
  entries: ZipEntry[],
  partPattern: RegExp,
  tagName: string,
  edits: IndexedTextEdit[] = [],
  changes: Record<string, any>,
) {
  const map = editMap(edits);
  if (!map.size) return entries;
  let index = 0;
  const regex = genericTextTagRegex(tagName);
  return entries.map((entry) => {
    if (!partPattern.test(entry.name)) return entry;
    let changed = false;
    regex.lastIndex = 0;
    const xml = entry.content.toString("utf8").replace(regex, (full, open, text, close) => {
      const currentText = decodeXmlText(text).trim();
      if (!currentText) return full;
      const currentIndex = index++;
      if (!map.has(currentIndex)) return full;
      const nextText = map.get(currentIndex) ?? "";
      if (nextText === currentText) return full;
      changed = true;
      changes.textEdits += 1;
      changes.editedTextIndexes.push(currentIndex);
      return `${open}${escXmlText(nextText)}${close}`;
    });
    if (changed) changes.editedParts.push(entry.name);
    return changed ? { ...entry, content: Buffer.from(xml, "utf8") } : entry;
  });
}

function hashBuffer(buffer: Buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function textHash(text: string) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function sha256Path(path: string) {
  return hashBuffer(await readFile(path));
}

async function officeTextForPath(path: string) {
  const ext = extname(path).toLowerCase();
  if (ext === ".docx") return (await readDocxText({ filePath: path })).text;
  if (ext === ".xlsx") return (await readXlsxText({ filePath: path })).text;
  if (ext === ".pptx") return (await readPptxText({ filePath: path })).text;
  return "";
}

export async function readDocxText(input: { filePath: string }) {
  if (!input.filePath) throw new Error("read_docx_text needs filePath.");
  const entries = readZip(await readFile(input.filePath));
  const paragraphs = extractDocxParagraphs(entries);
  const metadata = docxMetadataFromEntries(entries, input.filePath);
  return {
    status: "DOCX_TEXT_READ",
    filePath: input.filePath,
    metadata,
    created: metadata.created,
    createdDdmmyy: ddmmyy(metadata.created),
    paragraphCount: paragraphs.length,
    paragraphs,
    text: paragraphs.map((paragraph) => paragraph.text).join("\n"),
  };
}

function firstXmlValue(xml: string, tagName: string) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = xml.match(new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`));
  return match ? decodeXmlText(match[1]).trim() : null;
}

export async function readDocxMetadata(input: { filePath: string }) {
  if (!input.filePath) throw new Error("read_docx_metadata needs filePath.");
  const entries = readZip(await readFile(input.filePath));
  return docxMetadataFromEntries(entries, input.filePath);
}

function docxMetadataFromEntries(entries: ZipEntry[], filePath: string) {
  const core = entries.find((entry) => entry.name === "docProps/core.xml")?.content.toString("utf8") ?? "";
  const app = entries.find((entry) => entry.name === "docProps/app.xml")?.content.toString("utf8") ?? "";
  const custom = entries.find((entry) => entry.name === "docProps/custom.xml")?.content.toString("utf8") ?? "";
  return {
    status: "DOCX_METADATA_READ",
    filePath,
    created: firstXmlValue(core, "dcterms:created"),
    modified: firstXmlValue(core, "dcterms:modified"),
    creator: firstXmlValue(core, "dc:creator"),
    lastModifiedBy: firstXmlValue(core, "cp:lastModifiedBy"),
    revision: firstXmlValue(core, "cp:revision"),
    application: firstXmlValue(app, "Application"),
    company: firstXmlValue(app, "Company"),
    hasCustomProperties: Boolean(custom),
  };
}

export async function editDocxFile(input: OfficeEditInput) {
  if (!input.filePath) throw new Error("edit_docx_file needs filePath.");
  const entries = readZip(await readFile(input.filePath));
  const metadata = docxMetadataFromEntries(entries, input.filePath);
  const changes: Record<string, any> = {
    replacements: 0,
    paragraphEdits: 0,
    editedParagraphIndexes: [] as number[],
    editedParts: [] as string[],
    prependedText: false,
    appendedText: false,
    renamedWithCreatedDate: false,
  };

  const edited = entries.map((entry) => {
    const isDocumentPart = /^word\/(document|header\d+|footer\d+)\.xml$/.test(entry.name);
    if (!isDocumentPart) return entry;
    let xml = entry.content.toString("utf8");
    const replaced = applyReplacements(xml, input.replacements || []);
    xml = replaced.text;
    changes.replacements += replaced.count;
    xml = applyDocxParagraphEdits(xml, input.paragraphEdits || [], changes);

    if (entry.name === "word/document.xml" && input.prependText) {
      xml = prependDocxParagraph(xml, input.prependText, changes);
    }

    if (entry.name === "word/document.xml" && input.appendText) {
      const paragraph = `<w:p><w:r><w:t xml:space="preserve">${escXmlText(input.appendText)}</w:t></w:r></w:p>`;
      if (xml.includes("<w:sectPr")) xml = xml.replace("<w:sectPr", paragraph + "<w:sectPr");
      else xml = xml.replace("</w:body>", paragraph + "</w:body>");
      changes.appendedText = true;
    }

    if (replaced.count || changes.paragraphEdits || changes.prependedText || changes.appendedText) changes.editedParts.push(entry.name);
    return { ...entry, content: Buffer.from(xml, "utf8") };
  });

  const buffer = zipStore(edited);
  const targetPath = targetOutputPathWithMetadata(input, metadata);
  const outputPath = await writeEditedCopy(targetPath, defaultOutputPath(input.filePath), buffer);
  if (input.appendCreatedDateToFilename && outputPath !== input.filePath) {
    changes.renamedWithCreatedDate = true;
    changes.created = metadata.created;
    changes.createdDdmmyy = ddmmyy(metadata.created);
    await removeOldWorkingFile(input.filePath, outputPath);
  }
  return packageResult(input, buffer, changes, OFFICE_MIME[".docx"], outputPath);
}

export async function editDocxParagraphs(input: OfficeEditInput) {
  return editDocxFile({ ...input, saveInPlace: input.saveInPlace ?? true });
}

export async function readXlsxText(input: { filePath: string }) {
  if (!input.filePath) throw new Error("read_xlsx_text needs filePath.");
  const entries = readZip(await readFile(input.filePath));
  const items = extractIndexedTextItems(entries, /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/, "t");
  return {
    status: "XLSX_TEXT_READ",
    filePath: input.filePath,
    textItemCount: items.length,
    textItems: items,
    text: items.map((item) => `[${item.index}] ${item.text}`).join("\n"),
  };
}

export async function editXlsxFile(input: OfficeEditInput) {
  if (!input.filePath) throw new Error("edit_xlsx_file needs filePath.");
  const entries = readZip(await readFile(input.filePath));
  const changes: Record<string, any> = { replacements: 0, textEdits: 0, editedTextIndexes: [] as number[], renamedSheets: 0, editedParts: [] as string[] };
  const sheetRenames = input.sheetRenames || {};

  const replacedEntries = entries.map((entry) => {
    const isTextPart = entry.name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name);
    const isWorkbook = entry.name === "xl/workbook.xml";
    if (!isTextPart && !isWorkbook) return entry;
    let xml = entry.content.toString("utf8");
    let changed = false;

    if (isWorkbook) {
      for (const [from, to] of Object.entries(sheetRenames)) {
        const find = `name="${escXmlAttr(from)}"`;
        const replace = `name="${escXmlAttr(String(to))}"`;
        const before = xml;
        xml = xml.split(find).join(replace);
        if (xml !== before) {
          changes.renamedSheets += before.split(find).length - 1;
          changed = true;
        }
      }
    }

    if (isTextPart) {
      const replaced = applyReplacements(xml, input.replacements || []);
      xml = replaced.text;
      changes.replacements += replaced.count;
      if (replaced.count) changed = true;
    }

    if (changed) changes.editedParts.push(entry.name);
    return { ...entry, content: Buffer.from(xml, "utf8") };
  });
  const edited = applyIndexedTextEdits(replacedEntries, /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/, "t", input.textEdits || [], changes);

  const buffer = zipStore(edited);
  const outputPath = await writeEditedCopy(targetOutputPath(input), defaultOutputPath(input.filePath), buffer);
  return packageResult(input, buffer, changes, OFFICE_MIME[".xlsx"], outputPath);
}

export async function editXlsxText(input: OfficeEditInput) {
  return editXlsxFile({ ...input, saveInPlace: input.saveInPlace ?? true });
}

export async function readPptxText(input: { filePath: string }) {
  if (!input.filePath) throw new Error("read_pptx_text needs filePath.");
  const entries = readZip(await readFile(input.filePath));
  const items = extractIndexedTextItems(entries, /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/, "a:t");
  return {
    status: "PPTX_TEXT_READ",
    filePath: input.filePath,
    textItemCount: items.length,
    textItems: items,
    text: items.map((item) => `[${item.index}] ${item.text}`).join("\n"),
  };
}

export async function editPptxFile(input: OfficeEditInput) {
  if (!input.filePath) throw new Error("edit_pptx_file needs filePath.");
  const entries = readZip(await readFile(input.filePath));
  const changes: Record<string, any> = { replacements: 0, textEdits: 0, editedTextIndexes: [] as number[], editedParts: [] as string[] };

  const replacedEntries = entries.map((entry) => {
    const isSlideTextPart = /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/.test(entry.name);
    if (!isSlideTextPart) return entry;
    let xml = entry.content.toString("utf8");
    const replaced = applyReplacements(xml, input.replacements || []);
    xml = replaced.text;
    changes.replacements += replaced.count;
    if (replaced.count) changes.editedParts.push(entry.name);
    return { ...entry, content: Buffer.from(xml, "utf8") };
  });
  const edited = applyIndexedTextEdits(replacedEntries, /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/, "a:t", input.textEdits || [], changes);

  const buffer = zipStore(edited);
  const outputPath = await writeEditedCopy(targetOutputPath(input), defaultOutputPath(input.filePath), buffer);
  return packageResult(input, buffer, changes, OFFICE_MIME[".pptx"], outputPath);
}

export async function editPptxText(input: OfficeEditInput) {
  return editPptxFile({ ...input, saveInPlace: input.saveInPlace ?? true });
}

export async function verifyOfficeFileChanged(input: OfficeVerifyInput) {
  const beforePath = input.originalPath || input.beforePath;
  const afterPath = input.outputPath || input.afterPath || input.filePath;
  if (!beforePath) throw new Error("verify_office_file_changed needs originalPath or beforePath.");
  if (!afterPath) throw new Error("verify_office_file_changed needs outputPath, afterPath, or filePath.");
  const [beforeHash, afterHash, beforeText, afterText] = await Promise.all([
    sha256Path(beforePath),
    sha256Path(afterPath),
    officeTextForPath(beforePath),
    officeTextForPath(afterPath),
  ]);
  const beforeTextHash = textHash(beforeText);
  const afterTextHash = textHash(afterText);
  return {
    status: "OFFICE_CHANGE_VERIFIED",
    beforePath,
    afterPath,
    changed: beforeHash !== afterHash,
    textChanged: beforeTextHash !== afterTextHash,
    beforeHash,
    afterHash,
    beforeTextHash,
    afterTextHash,
    beforeTextPreview: beforeText.slice(0, 2000),
    afterTextPreview: afterText.slice(0, 2000),
  };
}

export function isOfficeEditToolForExtension(toolName: string, filePath: string) {
  const ext = extname(filePath).toLowerCase();
  return (
    (toolName === "edit_docx_file" && ext === ".docx") ||
    (toolName === "edit_xlsx_file" && ext === ".xlsx") ||
    (toolName === "edit_pptx_file" && ext === ".pptx")
  );
}
