import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { sessionLogDir } from "../logging/file-logger";

export interface FolderInventoryInput {
  action?: "scan" | "claim_next" | "mark_processed" | "mark_failed" | "status" | "reset";
  worklistId?: string;
  rootPath?: string;
  rootPaths?: string[];
  fileId?: string;
  agentId?: string;
  taskId?: string;
  outputPath?: string;
  outputSummary?: string;
  error?: string;
  newSince?: string;
  maxDepth?: number;
  maxFiles?: number;
  maxFolders?: number;
  maxPreviewBytes?: number;
  maxPreviewFiles?: number;
  hashMode?: "none" | "small" | "all";
  maxHashBytes?: number;
  includeHidden?: boolean;
  includeExtensions?: string[];
  excludeExtensions?: string[];
  excludeNames?: string[];
}

type InventoryEntryKind = "folder" | "file";

interface InventoryEntry {
  kind: InventoryEntryKind;
  name: string;
  path: string;
  relativePath: string;
  depth: number;
  modifiedAt: string;
  isNew: boolean;
  extension?: string;
  fileType?: string;
  mimeType?: string;
  sizeBytes?: number;
  sha256?: string | null;
  preview?: string | null;
  previewTruncated?: boolean;
}

interface WorklistFile extends InventoryEntry {
  kind: "file";
  fileId: string;
  processingStatus: "UNPROCESSED" | "CLAIMED" | "PROCESSED" | "FAILED";
  claimCount: number;
  claimedAt?: string | null;
  claimedBy?: string | null;
  processedAt?: string | null;
  failedAt?: string | null;
  outputPath?: string | null;
  outputSummary?: string | null;
  error?: string | null;
}

const DEFAULT_EXCLUDE_NAMES = new Set([".git", "node_modules", "$RECYCLE.BIN", "System Volume Information"]);
const TEXT_EXTENSIONS = new Set([
  ".csv", ".html", ".json", ".log", ".md", ".rtf", ".sql", ".text", ".tsv", ".txt", ".xml", ".yaml", ".yml",
  ".js", ".jsx", ".ts", ".tsx", ".css", ".scss", ".py", ".ps1", ".bat", ".cmd", ".sh",
]);

const TYPE_BY_EXTENSION: Record<string, { fileType: string; mimeType: string }> = {
  ".csv": { fileType: "table", mimeType: "text/csv" },
  ".doc": { fileType: "word_document_legacy", mimeType: "application/msword" },
  ".docx": { fileType: "word_document", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  ".gif": { fileType: "image", mimeType: "image/gif" },
  ".heic": { fileType: "image", mimeType: "image/heic" },
  ".html": { fileType: "web_document", mimeType: "text/html" },
  ".jpeg": { fileType: "image", mimeType: "image/jpeg" },
  ".jpg": { fileType: "image", mimeType: "image/jpeg" },
  ".json": { fileType: "structured_data", mimeType: "application/json" },
  ".md": { fileType: "markdown", mimeType: "text/markdown" },
  ".pdf": { fileType: "pdf", mimeType: "application/pdf" },
  ".png": { fileType: "image", mimeType: "image/png" },
  ".ppt": { fileType: "presentation_legacy", mimeType: "application/vnd.ms-powerpoint" },
  ".pptx": { fileType: "presentation", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  ".rtf": { fileType: "rich_text", mimeType: "application/rtf" },
  ".tsv": { fileType: "table", mimeType: "text/tab-separated-values" },
  ".txt": { fileType: "text", mimeType: "text/plain" },
  ".xls": { fileType: "spreadsheet_legacy", mimeType: "application/vnd.ms-excel" },
  ".xlsx": { fileType: "spreadsheet", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  ".xml": { fileType: "structured_data", mimeType: "application/xml" },
  ".zip": { fileType: "archive", mimeType: "application/zip" },
};

const worklistLocks = new Map<string, Promise<void>>();

async function withWorklistLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = worklistLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  const chained = previous.catch(() => undefined).then(() => current);
  worklistLocks.set(key, chained);
  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (worklistLocks.get(key) === chained) worklistLocks.delete(key);
  }
}

function asArray(value: any): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function safeFilePart(value: any, fallback = "worklist") {
  const cleaned = String(value ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
  return cleaned || fallback;
}

function fileIdFor(root: string, relativePath: string, sha256?: string | null) {
  const hash = createHash("sha256");
  hash.update(root);
  hash.update("\n");
  hash.update(relativePath);
  if (sha256) {
    hash.update("\n");
    hash.update(sha256);
  }
  return "file_" + hash.digest("hex").slice(0, 16);
}

function worklistFilePath(sessionId: string, worklistId = "default") {
  return join(sessionLogDir(sessionId), "outputs", "worklists", safeFilePart(worklistId), "worklist.json");
}

async function readWorklist(sessionId: string, worklistId = "default") {
  const filePath = worklistFilePath(sessionId, worklistId);
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

async function writeWorklist(sessionId: string, worklistId: string, state: any) {
  const filePath = worklistFilePath(sessionId, worklistId);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(state, null, 2), "utf8");
  return filePath;
}

function normalizeExtensions(values: any): Set<string> {
  return new Set(asArray(values).map((value) => {
    const clean = value.trim().toLowerCase();
    return clean ? (clean.startsWith(".") ? clean : "." + clean) : "";
  }).filter(Boolean));
}

function fileTypeFor(extension: string) {
  if (TYPE_BY_EXTENSION[extension]) return TYPE_BY_EXTENSION[extension];
  if (TEXT_EXTENSIONS.has(extension)) return { fileType: "text_or_code", mimeType: "text/plain" };
  return { fileType: extension ? "other_" + extension.slice(1) : "unknown", mimeType: "application/octet-stream" };
}

function isHiddenPath(relativePath: string) {
  return relativePath.split(/[\\/]+/).some((part) => part.startsWith("."));
}

function shouldPreview(extension: string, sizeBytes: number, previewBytes: number) {
  return TEXT_EXTENSIONS.has(extension) && sizeBytes > 0 && previewBytes > 0;
}

async function hashFile(filePath: string) {
  const hash = createHash("sha256");
  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolvePromise());
  });
  return hash.digest("hex");
}

async function safePreview(filePath: string, maxBytes: number) {
  try {
    const buffer = await readFile(filePath);
    const slice = buffer.subarray(0, maxBytes);
    const text = slice.toString("utf8").replace(/\u0000/g, "").replace(/\r\n/g, "\n");
    return {
      preview: text.length > 4000 ? text.slice(0, 4000) : text,
      previewTruncated: buffer.length > maxBytes,
    };
  } catch {
    return { preview: null, previewTruncated: false };
  }
}

function compactTree(folders: InventoryEntry[], files: InventoryEntry[]) {
  const lines = folders
    .map((folder) => ({ type: "folder", path: folder.relativePath, depth: folder.depth }))
    .concat(files.map((file) => ({ type: "file", path: file.relativePath, depth: file.depth })))
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, 500)
    .map((item) => `${"  ".repeat(Math.max(0, item.depth))}${item.type === "folder" ? "[D] " : "[F] "}${item.path || "."}`);
  return lines.join("\n");
}

export async function buildFolderInventory(input: FolderInventoryInput) {
  const rootCandidates = [...asArray(input.rootPath), ...asArray(input.rootPaths)];
  if (!rootCandidates.length) throw new Error("folder_inventory_parser needs rootPath or rootPaths.");

  const maxDepth = Math.max(0, Math.min(20, Number(input.maxDepth ?? 8)));
  const maxFiles = Math.max(1, Math.min(20000, Number(input.maxFiles ?? 5000)));
  const maxFolders = Math.max(1, Math.min(20000, Number(input.maxFolders ?? 5000)));
  const maxPreviewBytes = Math.max(0, Math.min(100000, Number(input.maxPreviewBytes ?? 2000)));
  const maxPreviewFiles = Math.max(0, Math.min(2000, Number(input.maxPreviewFiles ?? 200)));
  const maxHashBytes = Math.max(0, Math.min(500 * 1024 * 1024, Number(input.maxHashBytes ?? 25 * 1024 * 1024)));
  const hashMode = input.hashMode || "small";
  const includeHidden = Boolean(input.includeHidden);
  const includeExtensions = normalizeExtensions(input.includeExtensions);
  const excludeExtensions = normalizeExtensions(input.excludeExtensions);
  const excludeNames = new Set([...DEFAULT_EXCLUDE_NAMES, ...asArray(input.excludeNames)]);
  const newSinceDate = input.newSince ? new Date(input.newSince) : null;
  const newSinceMs = newSinceDate && Number.isFinite(newSinceDate.getTime()) ? newSinceDate.getTime() : null;

  const folders: InventoryEntry[] = [];
  const files: InventoryEntry[] = [];
  const skipped: Record<string, number> = {};
  const roots = rootCandidates.map((rootPath) => resolve(rootPath));

  async function walk(root: string, folderPath: string, depth: number) {
    if (depth > maxDepth || folders.length >= maxFolders || files.length >= maxFiles) return;
    let entries;
    try {
      entries = await readdir(folderPath, { withFileTypes: true });
    } catch {
      skipped.unreadableFolder = (skipped.unreadableFolder || 0) + 1;
      return;
    }

    for (const entry of entries) {
      if (files.length >= maxFiles || folders.length >= maxFolders) return;
      if (excludeNames.has(entry.name)) {
        skipped.excludedName = (skipped.excludedName || 0) + 1;
        continue;
      }

      const fullPath = resolve(folderPath, entry.name);
      const relativePath = relative(root, fullPath).replace(/\\/g, "/");
      if (!includeHidden && isHiddenPath(relativePath)) {
        skipped.hidden = (skipped.hidden || 0) + 1;
        continue;
      }

      let itemStat;
      try {
        itemStat = await stat(fullPath);
      } catch {
        skipped.unreadableEntry = (skipped.unreadableEntry || 0) + 1;
        continue;
      }

      const isNew = newSinceMs === null ? true : itemStat.mtime.getTime() >= newSinceMs;
      if (entry.isDirectory()) {
        folders.push({
          kind: "folder",
          name: entry.name,
          path: fullPath,
          relativePath,
          depth,
          modifiedAt: itemStat.mtime.toISOString(),
          isNew,
        });
        await walk(root, fullPath, depth + 1);
        continue;
      }

      if (!entry.isFile()) {
        skipped.nonFile = (skipped.nonFile || 0) + 1;
        continue;
      }

      const extension = extname(entry.name).toLowerCase();
      if (includeExtensions.size && !includeExtensions.has(extension)) {
        skipped.notIncludedExtension = (skipped.notIncludedExtension || 0) + 1;
        continue;
      }
      if (excludeExtensions.has(extension)) {
        skipped.excludedExtension = (skipped.excludedExtension || 0) + 1;
        continue;
      }

      const type = fileTypeFor(extension);
      const file: InventoryEntry = {
        kind: "file",
        name: entry.name,
        path: fullPath,
        relativePath,
        depth,
        modifiedAt: itemStat.mtime.toISOString(),
        isNew,
        extension: extension || undefined,
        fileType: type.fileType,
        mimeType: type.mimeType,
        sizeBytes: itemStat.size,
        sha256: null,
        preview: null,
        previewTruncated: false,
      };

      if (hashMode === "all" || (hashMode === "small" && itemStat.size <= maxHashBytes)) {
        try {
          file.sha256 = await hashFile(fullPath);
        } catch {
          skipped.unhashable = (skipped.unhashable || 0) + 1;
        }
      }

      if (files.length < maxPreviewFiles && shouldPreview(extension, itemStat.size, maxPreviewBytes)) {
        const preview = await safePreview(fullPath, maxPreviewBytes);
        file.preview = preview.preview;
        file.previewTruncated = preview.previewTruncated;
      }

      files.push(file);
    }
  }

  for (const root of roots) {
    const rootStat = await stat(root).catch(() => null);
    if (!rootStat?.isDirectory()) throw new Error("Inventory root is not a readable folder: " + root);
    folders.push({
      kind: "folder",
      name: basename(root),
      path: root,
      relativePath: ".",
      depth: 0,
      modifiedAt: rootStat.mtime.toISOString(),
      isNew: newSinceMs === null ? true : rootStat.mtime.getTime() >= newSinceMs,
    });
    await walk(root, root, 1);
  }

  const filesByType = files.reduce<Record<string, number>>((acc, file) => {
    const key = file.fileType || "unknown";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  const totalBytes = files.reduce((sum, file) => sum + (file.sizeBytes || 0), 0);
  const manifest = {
    status: "FOLDER_INVENTORY_READY",
    generatedAt: new Date().toISOString(),
    roots,
    limits: { maxDepth, maxFiles, maxFolders, maxPreviewBytes, maxPreviewFiles, hashMode, maxHashBytes },
    filters: {
      newSince: newSinceMs === null ? null : new Date(newSinceMs).toISOString(),
      includeHidden,
      includeExtensions: Array.from(includeExtensions),
      excludeExtensions: Array.from(excludeExtensions),
      excludeNames: Array.from(excludeNames),
    },
    summary: {
      folderCount: folders.length,
      fileCount: files.length,
      totalBytes,
      filesByType,
      newFolderCount: folders.filter((folder) => folder.isNew).length,
      newFileCount: files.filter((file) => file.isNew).length,
      skipped,
    },
    treeText: compactTree(folders, files),
    folders,
    files,
    llmDelegationHints: {
      recommendedFirstPass: "Use summary, treeText, file metadata, and previews only. Request full file contents only for files selected for editing.",
      suggestedBuckets: ["rename_candidates", "duplicate_candidates", "folder_cleanup", "document_editing", "human_review_needed"],
      highValueFields: ["relativePath", "fileType", "sizeBytes", "modifiedAt", "sha256", "preview"],
    },
  };

  return manifest;
}

function summarizeWorklist(state: any) {
  const files: WorklistFile[] = Array.isArray(state?.files) ? state.files : [];
  const byStatus = files.reduce((acc: Record<string, number>, file: WorklistFile) => {
    const key = file.processingStatus || "UNPROCESSED";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  return {
    ...(state?.summary || {}),
    worklistId: state?.worklistId || "default",
    totalWorklistFiles: files.length,
    unprocessedCount: byStatus.UNPROCESSED || 0,
    claimedCount: byStatus.CLAIMED || 0,
    processedCount: byStatus.PROCESSED || 0,
    failedCount: byStatus.FAILED || 0,
    byProcessingStatus: byStatus,
    allProcessed: files.length > 0 && !((byStatus.UNPROCESSED || 0) + (byStatus.CLAIMED || 0)),
  };
}

function mergeWorklistFiles(existingFiles: WorklistFile[], scannedFiles: InventoryEntry[], roots: string[]) {
  const existingById = new Map(existingFiles.map((file) => [file.fileId, file]));
  return scannedFiles.map((file) => {
    const root = roots.find((candidate) => file.path.startsWith(candidate)) || roots[0] || "";
    const fileId = fileIdFor(root, file.relativePath, file.sha256);
    const existing = existingById.get(fileId);
    return {
      ...file,
      fileId,
      processingStatus: existing?.processingStatus || "UNPROCESSED",
      claimCount: existing?.claimCount || 0,
      claimedAt: existing?.claimedAt || null,
      claimedBy: existing?.claimedBy || null,
      processedAt: existing?.processedAt || null,
      failedAt: existing?.failedAt || null,
      outputPath: existing?.outputPath || null,
      outputSummary: existing?.outputSummary || null,
      error: existing?.error || null,
    } as WorklistFile;
  });
}

export async function runFolderWorklistTool(input: FolderInventoryInput, context: { sessionId: string }) {
  const action = input.action || "scan";
  const worklistId = input.worklistId || "default";
  return withWorklistLock(context.sessionId + ":" + worklistId, async () => runFolderWorklistToolUnlocked(input, context, action, worklistId));
}

async function runFolderWorklistToolUnlocked(input: FolderInventoryInput, context: { sessionId: string }, action: string, worklistId: string) {
  if (action === "scan" || action === "reset") {
    const existing = action === "reset" ? null : await readWorklist(context.sessionId, worklistId);
    const inventory = await buildFolderInventory(input);
    const files = mergeWorklistFiles(Array.isArray(existing?.files) ? existing.files : [], inventory.files, inventory.roots);
    const state = {
      ...inventory,
      status: "FOLDER_WORKLIST_READY",
      worklistId,
      updatedAt: new Date().toISOString(),
      worklistPath: worklistFilePath(context.sessionId, worklistId),
      files,
      summary: {
        ...inventory.summary,
        ...summarizeWorklist({ ...inventory, worklistId, files }),
      },
      llmDelegationHints: {
        ...inventory.llmDelegationHints,
        loop: "Call claim_next to get one unprocessed fileId, send that file to an editing agent, then call mark_processed or mark_failed with the same fileId.",
      },
    };
    const path = await writeWorklist(context.sessionId, worklistId, state);
    return { ...state, worklistPath: path };
  }

  const state = await readWorklist(context.sessionId, worklistId);
  if (!state) throw new Error("No folder worklist found. Run action=scan first.");

  if (action === "status") {
    state.summary = { ...state.summary, ...summarizeWorklist(state) };
    return { ...state, status: "FOLDER_WORKLIST_STATUS" };
  }

  if (action === "claim_next") {
    const files = Array.isArray(state.files) ? state.files : [];
    const next = files.find((file: WorklistFile) => file.processingStatus === "UNPROCESSED" && file.isNew !== false);
    if (!next) {
      state.updatedAt = new Date().toISOString();
      state.summary = { ...state.summary, ...summarizeWorklist(state) };
      await writeWorklist(context.sessionId, worklistId, state);
      return {
        status: "ALL_FILES_PROCESSED",
        worklistId,
        worklistPath: worklistFilePath(context.sessionId, worklistId),
        summary: state.summary,
        currentFile: null,
      };
    }
    next.processingStatus = "CLAIMED";
    next.claimCount = Number(next.claimCount || 0) + 1;
    next.claimedAt = new Date().toISOString();
    next.claimedBy = input.agentId || input.taskId || null;
    next.error = null;
    state.updatedAt = new Date().toISOString();
    state.summary = { ...state.summary, ...summarizeWorklist(state) };
    await writeWorklist(context.sessionId, worklistId, state);
    return {
      status: "FILE_CLAIMED",
      worklistId,
      worklistPath: worklistFilePath(context.sessionId, worklistId),
      summary: state.summary,
      currentFile: next,
      fileId: next.fileId,
      filePath: next.path,
      relativePath: next.relativePath,
      fileType: next.fileType,
      mimeType: next.mimeType,
      preview: next.preview,
    };
  }

  const fileId = input.fileId || (input as any).currentFile?.fileId || (input as any).data?.fileId;
  if (!fileId) throw new Error(action + " needs fileId.");
  const file = (Array.isArray(state.files) ? state.files : []).find((item: WorklistFile) => item.fileId === fileId);
  if (!file) throw new Error("Unknown fileId: " + fileId);

  if (action === "mark_processed") {
    file.processingStatus = "PROCESSED";
    file.processedAt = new Date().toISOString();
    file.outputPath = input.outputPath || (input as any).editedFilePath || file.outputPath || null;
    file.outputSummary = input.outputSummary || (input as any).summary || (input as any).message || file.outputSummary || null;
    file.error = null;
  } else if (action === "mark_failed") {
    file.processingStatus = "FAILED";
    file.failedAt = new Date().toISOString();
    file.error = input.error || (input as any).message || "File processing failed.";
  } else {
    throw new Error("Unsupported folder_inventory_parser action: " + action);
  }

  state.updatedAt = new Date().toISOString();
  state.summary = { ...state.summary, ...summarizeWorklist(state) };
  await writeWorklist(context.sessionId, worklistId, state);
  return {
    status: action === "mark_processed" ? "FILE_PROCESSED" : "FILE_FAILED",
    worklistId,
    worklistPath: worklistFilePath(context.sessionId, worklistId),
    summary: state.summary,
    fileId,
    file,
  };
}
