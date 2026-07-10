import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { inflateRawSync } from "node:zlib";

interface ZipEntry {
  name: string;
  content: Buffer;
}

function ddmmyy(value: string | Date | null | undefined) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const year = String(date.getUTCFullYear()).slice(-2);
  return day + month + year;
}

function decodeXmlText(value: string) {
  return String(value ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function firstXmlValue(xml: string, tagName: string) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = xml.match(new RegExp(`<${escaped}\\b[^>]*>([\\s\\S]*?)<\\/${escaped}>`));
  return match ? decodeXmlText(match[1]).trim() : null;
}

function findEndOfCentralDirectory(buffer: Buffer) {
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65558); offset--) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  throw new Error("ZIP directory not found.");
}

function readZip(buffer: Buffer): ZipEntry[] {
  const eocd = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  let cursor = centralOffset;

  for (let index = 0; index < entryCount; index++) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error("ZIP central directory is corrupt.");
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");

    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("ZIP local file header is corrupt.");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const content =
      method === 0 ? Buffer.from(compressed) :
      method === 8 ? inflateRawSync(compressed) :
      null;
    if (content) entries.push({ name, content });
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

function officeCoreMetadata(entries: ZipEntry[]) {
  const core = entries.find((entry) => entry.name === "docProps/core.xml")?.content.toString("utf8") ?? "";
  const app = entries.find((entry) => entry.name === "docProps/app.xml")?.content.toString("utf8") ?? "";
  if (!core && !app) return null;
  return {
    created: firstXmlValue(core, "dcterms:created"),
    modified: firstXmlValue(core, "dcterms:modified"),
    creator: firstXmlValue(core, "dc:creator"),
    lastModifiedBy: firstXmlValue(core, "cp:lastModifiedBy"),
    revision: firstXmlValue(core, "cp:revision"),
    application: firstXmlValue(app, "Application"),
    company: firstXmlValue(app, "Company"),
  };
}

async function readOfficeMetadata(filePath: string, extension: string) {
  if (![".docx", ".xlsx", ".pptx"].includes(extension)) return null;
  try {
    return officeCoreMetadata(readZip(await readFile(filePath)));
  } catch (error: any) {
    return { error: error?.message ?? String(error) };
  }
}

export async function readFileMetadata(args: any) {
  const filePath = String(args?.filePath || "");
  if (!filePath) throw new Error("read_file_metadata needs filePath.");
  const info = await stat(filePath);
  const extension = extname(filePath).toLowerCase();
  const officeMetadata = await readOfficeMetadata(filePath, extension);
  const bestCreated = officeMetadata && "created" in officeMetadata && officeMetadata.created
    ? officeMetadata.created
    : info.birthtime.toISOString();

  return {
    status: "FILE_METADATA_READ",
    filePath,
    fileName: basename(filePath),
    extension,
    sizeBytes: info.size,
    filesystem: {
      created: info.birthtime.toISOString(),
      modified: info.mtime.toISOString(),
      accessed: info.atime.toISOString(),
      changed: info.ctime.toISOString(),
      createdDdmmyy: ddmmyy(info.birthtime),
      modifiedDdmmyy: ddmmyy(info.mtime),
    },
    internal: officeMetadata,
    created: bestCreated,
    createdDdmmyy: ddmmyy(bestCreated),
  };
}
