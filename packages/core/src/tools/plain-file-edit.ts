import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

const TEXT_EXTENSIONS = new Set([".txt", ".md", ".json", ".csv", ".html", ".xml", ".rtf"]);

function ensureSupported(filePath: string) {
  const extension = extname(filePath).toLowerCase();
  if (!TEXT_EXTENSIONS.has(extension)) {
    throw new Error("Plain file tools only support .txt, .md, .json, .csv, .html, .xml, and .rtf files.");
  }
  return extension;
}

function sha256Text(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sha256Buffer(value: Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeText(value: string, extension: string) {
  if (extension !== ".json") return value;
  try {
    return JSON.stringify(JSON.parse(value), null, 2) + "\n";
  } catch {
    return value;
  }
}

function appendSuffix(filePath: string, suffix: string) {
  const extension = extname(filePath);
  const stem = basename(filePath, extension);
  return join(dirname(filePath), `${stem}${suffix}${extension}`);
}

export async function readPlainFile(args: any) {
  const filePath = String(args?.filePath || "");
  if (!filePath) throw new Error("read_plain_file needs filePath.");
  const extension = ensureSupported(filePath);
  const maxBytes = Number(args?.maxBytes || 200_000);
  const buffer = await readFile(filePath);
  const truncated = buffer.length > maxBytes;
  const text = buffer.subarray(0, Math.max(0, maxBytes)).toString("utf8");
  return {
    status: "PLAIN_FILE_READ",
    filePath,
    extension,
    bytes: buffer.length,
    sha256: sha256Buffer(buffer),
    truncated,
    text,
  };
}

export async function writePlainFile(args: any) {
  const filePath = String(args?.filePath || "");
  if (!filePath) throw new Error("write_plain_file needs filePath.");
  const extension = ensureSupported(filePath);
  let text = String(args?.text ?? "");
  text = normalizeText(text, extension);

  if (args?.createParentDirectories !== false) {
    await mkdir(dirname(filePath), { recursive: true });
  }

  await writeFile(filePath, text, "utf8");

  return {
    status: "PLAIN_FILE_WRITTEN",
    outputPath: filePath,
    extension,
    bytes: Buffer.byteLength(text, "utf8"),
    sha256: sha256Text(text),
  };
}

export async function editPlainFile(args: any) {
  const filePath = String(args?.filePath || "");
  if (!filePath) throw new Error("edit_plain_file needs filePath.");
  const extension = ensureSupported(filePath);
  const before = await readFile(filePath, "utf8");
  let after = String(args?.text ?? before);
  const changes: string[] = [];

  if (Array.isArray(args?.replacements)) {
    for (const replacement of args.replacements) {
      const find = String(replacement?.find ?? "");
      if (!find) continue;
      const replace = String(replacement?.replace ?? "");
      after = after.split(find).join(replace);
      changes.push(`Replaced "${find}" with "${replace}".`);
    }
  }

  if (args?.prependText) {
    after = String(args.prependText) + (after.startsWith("\n") ? "" : "\n") + after;
    changes.push("Prepended text.");
  }

  if (args?.appendText) {
    after = after + (after.endsWith("\n") ? "" : "\n") + String(args.appendText);
    changes.push("Appended text.");
  }

  after = normalizeText(after, extension);

  const saveInPlace = args?.saveInPlace !== false;
  const outputPath = saveInPlace ? filePath : String(args?.outputPath || appendSuffix(filePath, ".edited"));
  await writeFile(outputPath, after, "utf8");

  if (args?.renameTo && saveInPlace) {
    const renamedPath = join(dirname(filePath), basename(String(args.renameTo)));
    await rename(outputPath, renamedPath);
    return {
      status: "PLAIN_FILE_EDITED",
      originalPath: filePath,
      outputPath: renamedPath,
      extension,
      bytes: Buffer.byteLength(after, "utf8"),
      beforeSha256: sha256Text(before),
      afterSha256: sha256Text(after),
      changed: before !== after || renamedPath !== filePath,
      changes,
    };
  }

  return {
    status: "PLAIN_FILE_EDITED",
    originalPath: filePath,
    outputPath,
    extension,
    bytes: Buffer.byteLength(after, "utf8"),
    beforeSha256: sha256Text(before),
    afterSha256: sha256Text(after),
    changed: before !== after || outputPath !== filePath,
    changes,
  };
}

export async function verifyPlainFileChanged(args: any) {
  const beforePath = String(args?.originalPath || args?.beforePath || "");
  const afterPath = String(args?.outputPath || args?.afterPath || args?.filePath || "");
  if (!beforePath || !afterPath) throw new Error("verify_plain_file_changed needs originalPath and outputPath.");
  ensureSupported(afterPath);
  const before = await readFile(beforePath);
  const after = await readFile(afterPath);
  return {
    status: "PLAIN_FILE_VERIFIED",
    beforePath,
    afterPath,
    beforeBytes: before.length,
    afterBytes: after.length,
    beforeSha256: sha256Buffer(before),
    afterSha256: sha256Buffer(after),
    changed: before.length !== after.length || !before.equals(after),
  };
}
