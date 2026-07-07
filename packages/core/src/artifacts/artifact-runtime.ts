import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, extname, join, relative } from "node:path";
import { sessionLogDir } from "../logging/file-logger";

export interface SavedArtifact {
  id: string;
  kind: string;
  title: string;
  filePath: string;
  fileName: string;
  relativePath: string;
  bytes: number;
  sha256: string;
  mimeType: string;
  previewUrl: string;
  downloadUrl: string;
  createdAt: string;
  agentId?: string | null;
  taskId?: string | null;
  lineId?: string | null;
}

export interface SaveArtifactInput {
  sessionId: string;
  agentId?: string | null;
  taskId?: string | null;
  lineId?: string | null;
  kind: string;
  title: string;
  fileName: string;
  content: string | Buffer;
  mimeType?: string;
}

function safeFilePart(value: any, fallback = "artifact") {
  const cleaned = String(value ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
  return cleaned || fallback;
}

function uniqueId() {
  return new Date().toISOString().replace(/[:.]/g, "-") + "_" + Math.random().toString(16).slice(2, 10);
}

function mimeFor(fileName: string, fallback = "application/octet-stream") {
  switch (extname(fileName).toLowerCase()) {
    case ".csv": return "text/csv";
    case ".docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".html": return "text/html";
    case ".json": return "application/json";
    case ".md": return "text/markdown";
    case ".mmd": return "text/plain";
    case ".pdf": return "application/pdf";
    case ".svg": return "image/svg+xml";
    case ".txt": return "text/plain";
    case ".jsx": return "text/javascript";
    default: return fallback;
  }
}

async function readManifest(filePath: string) {
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8"));
    return Array.isArray(parsed?.artifacts) ? parsed.artifacts : [];
  } catch {
    return [];
  }
}

export async function saveSessionArtifact(input: SaveArtifactInput): Promise<SavedArtifact> {
  const id = uniqueId();
  const fileName = safeFilePart(input.fileName, input.kind || "artifact");
  const folder = join(sessionLogDir(input.sessionId), "outputs", "artifacts", safeFilePart(input.kind));
  const filePath = join(folder, fileName);
  await mkdir(dirname(filePath), { recursive: true });

  const bytes = Buffer.isBuffer(input.content) ? input.content : Buffer.from(input.content, "utf8");
  await writeFile(filePath, bytes);

  const sessionRoot = sessionLogDir(input.sessionId);
  const relativePath = relative(sessionRoot, filePath).replace(/\\/g, "/");
  const createdAt = new Date().toISOString();
  const artifact: SavedArtifact = {
    id,
    kind: input.kind,
    title: input.title,
    filePath,
    fileName,
    relativePath,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mimeType: input.mimeType || mimeFor(fileName),
    previewUrl: "/api/sessions/" + encodeURIComponent(input.sessionId) + "/file?path=" + encodeURIComponent(filePath),
    downloadUrl: "/api/sessions/" + encodeURIComponent(input.sessionId) + "/file?path=" + encodeURIComponent(filePath),
    createdAt,
    agentId: input.agentId ?? null,
    taskId: input.taskId ?? null,
    lineId: input.lineId ?? null,
  };

  const manifestPath = join(sessionRoot, "outputs", "artifacts", "manifest.json");
  await mkdir(dirname(manifestPath), { recursive: true });
  const artifacts = await readManifest(manifestPath);
  artifacts.push(artifact);
  await writeFile(manifestPath, JSON.stringify({ sessionId: input.sessionId, artifacts }, null, 2), "utf8");

  return artifact;
}
