import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { logSessionEvent } from "../logging/file-logger";
import { saveSessionArtifact, SavedArtifact } from "../artifacts/artifact-runtime";
import { getFootbMacPrisma } from "@repo/database";
import { boardroomToolById } from "./tool-registry";
import { runFolderWorklistTool } from "./folder-inventory";
import {
  editDocxFile,
  editDocxParagraphs,
  editPptxFile,
  editPptxText,
  editXlsxFile,
  editXlsxText,
  isOfficeEditToolForExtension,
  readDocxMetadata,
  readDocxText,
  readPptxText,
  readXlsxText,
  verifyOfficeFileChanged,
} from "./office-edit";
import { readFileMetadata } from "./file-metadata";
import { editPlainFile, readPlainFile, verifyPlainFileChanged, writePlainFile } from "./plain-file-edit";

const execFileAsync = promisify(execFile);

function pythonWorkerEnv() {
  return {
    ...process.env,
    PYTHONIOENCODING: process.env.PYTHONIOENCODING || "utf-8",
    PYTHONUTF8: process.env.PYTHONUTF8 || "1",
  };
}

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

const FOOTBMAC_WORKING_ROOT = "C:\\Users\\raych\\OneDrive\\Documents\\FootbMac Working Dir";
const FOOTBMAC_TEXT_PACKET_CHARS = 8000;

function safeFolderPart(value: any, fallback = "session") {
  const cleaned = String(value ?? "")
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 90);
  return cleaned || fallback;
}

async function footbmacSessionWorkingDirectory(args: any, context: ToolExecutionContext) {
  const root = String(
    args?.workingRoot ||
    args?.working_root ||
    args?.baseWorkingDirectory ||
    args?.base_working_directory ||
    process.env.FOOTBMAC_WORKING_DIR ||
    FOOTBMAC_WORKING_ROOT
  );
  const explicitOutput =
    args?.outputFolder ||
    args?.output_folder ||
    args?.inputPayload?.outputFolder ||
    args?.inputPayload?.output_folder ||
    args?.inputPayload?.data?.outputFolder ||
    args?.inputPayload?.data?.output_folder;
  if (explicitOutput) {
    await mkdir(String(explicitOutput), { recursive: true });
    return String(explicitOutput);
  }
  const sessionFolder = join(root, "session_" + safeFolderPart(context.sessionId, "current").slice(0, 8));
  await mkdir(sessionFolder, { recursive: true });
  return sessionFolder;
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

function firstJsonObject(text: string) {
  const trimmed = String(text || "").trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Python worker did not return JSON.");
  return JSON.parse(trimmed.slice(start, end + 1));
}

async function readJsonFile(path: string) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function runFileMigrationIntakeWorker(args: any, context: ToolExecutionContext) {
  const uploadPath = args?.uploadPath || args?.upload_path || args?.rootPath || args?.folderPath || args?.path;
  const userId = args?.userId || args?.user_id || args?.customerId || "local_user";
  if (!uploadPath) throw new Error("file_migration_intake_worker needs uploadPath.");

  const pythonCommand = String(args?.pythonCommand || process.env.PYTHON || "python");
  const scriptPath = resolve(process.cwd(), "workers", "file_migration_worker.py");
  const batchId = String(args?.batchId || args?.batch_id || context.sessionId);
  const workerArgs = [
    scriptPath,
    "--upload-path", String(uploadPath),
    "--user-id", String(userId),
    "--batch-id", batchId,
    "--server-url", String(args?.serverUrl || process.env.BOARDROOM_SERVER_URL || "http://localhost:3002"),
  ];

  const optionalFlags: [string, any][] = [
    ["--storage-root", args?.storageRoot || args?.storage_root],
    ["--log-root", args?.logRoot || args?.log_root || process.env.BOARDROOM_LOG_DIR],
    ["--worklist-id", args?.worklistId || args?.worklist_id],
    ["--storage-uri-prefix", args?.storageUriPrefix || args?.storage_uri_prefix],
    ["--stable-seconds", args?.stableSeconds || args?.stable_seconds],
    ["--timeout-seconds", args?.timeoutSeconds || args?.timeout_seconds],
    ["--poll-seconds", args?.pollSeconds || args?.poll_seconds],
    ["--max-preview-bytes", args?.maxPreviewBytes || args?.max_preview_bytes],
    ["--agent", args?.agent || args?.agentName],
  ];
  for (const [flag, value] of optionalFlags) {
    if (value !== undefined && value !== null && value !== "") workerArgs.push(flag, String(value));
  }

  const timeoutSeconds = Number(args?.timeoutSeconds || args?.timeout_seconds || 1800);
  const { stdout, stderr } = await execFileAsync(pythonCommand, workerArgs, {
    cwd: process.cwd(),
    env: pythonWorkerEnv(),
    timeout: Math.max(30, timeoutSeconds + 60) * 1000,
    maxBuffer: 1024 * 1024 * 20,
  });
  const result = firstJsonObject(stdout);
  const manifest = result.manifestPath ? await readJsonFile(result.manifestPath) : null;
  const dispatchQueue = result.dispatchQueuePath ? await readJsonFile(result.dispatchQueuePath) : [];
  const firstOfficeJob = Array.isArray(dispatchQueue) ? dispatchQueue[0] ?? null : null;
  return {
    ...result,
    status: result.status || "BATCH_READY",
    stderr: stderr ? String(stderr).slice(0, 4000) : "",
    manifestSummary: manifest?.summary ?? null,
    roots: manifest?.roots ?? [],
    files: Array.isArray(manifest?.files) ? manifest.files.slice(0, 1000) : [],
    dispatchQueue: Array.isArray(dispatchQueue) ? dispatchQueue : [],
    firstOfficeJob,
    firstFilePayload: firstOfficeJob?.message ?? null,
  };
}

async function runPythonJsonWorker(scriptName: string, workerArgs: string[], args: any) {
  const pythonCommand = String(args?.pythonCommand || process.env.PYTHON || "python");
  const scriptPath = resolve(process.cwd(), "workers", scriptName);
  const timeoutSeconds = Number(args?.timeoutSeconds || args?.timeout_seconds || 1800);
  const { stdout, stderr } = await execFileAsync(pythonCommand, [scriptPath, ...workerArgs], {
    cwd: resolve(process.cwd(), "workers"),
    env: pythonWorkerEnv(),
    timeout: Math.max(30, timeoutSeconds + 60) * 1000,
    maxBuffer: 1024 * 1024 * 50,
  });
  return {
    ...firstJsonObject(stdout),
    stderr: stderr ? String(stderr).slice(0, 4000) : "",
  };
}

async function writeWorkerInputFile(workingDirectory: string, toolName: string, payload: any, context: ToolExecutionContext) {
  const inputDir = join(workingDirectory, "worker_inputs");
  await mkdir(inputDir, { recursive: true });
  const taskPart = safeFolderPart(context.taskId || Date.now(), "task");
  const toolPart = safeFolderPart(toolName, "tool");
  const filePath = join(inputDir, `${taskPart}_${toolPart}_input.json`);
  await writeFile(filePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return filePath;
}

async function runFileBackupWorker(args: any) {
  const sourceFolder = args?.sourceFolder || args?.source_folder || args?.uploadPath || args?.folderPath || args?.path;
  const workingDirectory = args?.workingDirectory || args?.working_directory || args?.workingRoot || args?.storageRoot;
  const workerArgs: string[] = [];
  if (sourceFolder) workerArgs.push("--source-folder", String(sourceFolder));
  if (workingDirectory) workerArgs.push("--working-directory", String(workingDirectory));
  if (args?.batchId || args?.batch_id) workerArgs.push("--batch-id", String(args.batchId || args.batch_id));
  if (args?.stableSeconds || args?.stable_seconds) workerArgs.push("--stable-seconds", String(args.stableSeconds || args.stable_seconds));
  if (args?.timeoutSeconds || args?.timeout_seconds) workerArgs.push("--timeout-seconds", String(args.timeoutSeconds || args.timeout_seconds));
  if (args?.pollSeconds || args?.poll_seconds) workerArgs.push("--poll-seconds", String(args.pollSeconds || args.poll_seconds));
  if (args?.force === true) workerArgs.push("--force");
  return runPythonJsonWorker("file_backup_worker.py", workerArgs, args);
}

async function runFileListGeneratorWorker(args: any) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const workingDirectory = args?.workingDirectory || args?.working_directory || inputData.workingDirectory;
  const batchRoot = args?.batchRoot || args?.batch_root || inputData.batchRoot || inputPayload.batchRoot;
  const workerArgs: string[] = [];
  if (workingDirectory) workerArgs.push("--working-directory", String(workingDirectory));
  if (batchRoot) workerArgs.push("--batch-root", String(batchRoot));
  if (args?.maxFiles || args?.max_files) workerArgs.push("--max-files", String(args.maxFiles || args.max_files));
  return runPythonJsonWorker("file_list_generator_worker.py", workerArgs, args);
}

async function runFileFeederWorker(args: any, context: ToolExecutionContext) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const workingDirectory = args?.workingDirectory || args?.working_directory || inputData.workingDirectory;
  const listPath = args?.listPath || args?.list_path || inputData.listPath || inputPayload.listPath;
  const workerArgs: string[] = [];
  if (workingDirectory) workerArgs.push("--working-directory", String(workingDirectory));
  if (listPath) workerArgs.push("--list-path", String(listPath));
  const inputFile = await writeWorkerInputFile(String(workingDirectory || process.cwd()), "file_feeder_worker", inputPayload, context);
  workerArgs.push("--input-json-file", inputFile);
  if (args?.includeNonOffice === true || args?.include_non_office === true) workerArgs.push("--include-non-office");
  return runPythonJsonWorker("file_feeder_worker.py", workerArgs, args);
}

function firstString(...values: any[]) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function nestedValue(source: any, ...path: string[]) {
  let cursor = source;
  for (const part of path) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

function parseJsonObject(value: any) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeFootbMacPayload(args: any) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const parsed = inputPayload.parsed && typeof inputPayload.parsed === "object" ? inputPayload.parsed : {};
  const content = inputPayload.content && typeof inputPayload.content === "object" ? inputPayload.content : {};
  const userMessageJson = parseJsonObject(inputPayload.userMessage || args?.userMessage);
  const rawJson = parseJsonObject(inputPayload.raw || args?.raw);
  const stringContentJson = parseJsonObject(typeof inputPayload.content === "string" ? inputPayload.content : "");

  const fixture = firstString(
    args?.Fixture,
    args?.matchfixture,
    args?.matchFixture,
    args?.fixture,
    args?.fixtureName,
    inputPayload.Fixture,
    inputPayload.matchfixture,
    inputPayload.matchFixture,
    inputPayload.fixture,
    inputPayload.fixtureName,
    inputData.Fixture,
    inputData.matchfixture,
    inputData.fixture,
    parsed.Fixture,
    parsed.matchfixture,
    parsed.fixture,
    content.Fixture,
    content.matchfixture,
    content.fixture,
    userMessageJson.Fixture,
    userMessageJson.matchfixture,
    userMessageJson.fixture,
    rawJson.Fixture,
    rawJson.matchfixture,
    rawJson.fixture,
    stringContentJson.Fixture,
    stringContentJson.matchfixture,
    stringContentJson.fixture,
    typeof args?.content === "string" ? args.content : "",
    typeof inputPayload.content === "string" ? inputPayload.content : "",
    inputPayload.userMessage,
    args?.userMessage
  );

  const homeTeamObject = args?.HomeTeam || inputPayload.HomeTeam || inputData.HomeTeam || parsed.HomeTeam || content.HomeTeam || userMessageJson.HomeTeam || rawJson.HomeTeam || stringContentJson.HomeTeam || {};
  const awayTeamObject = args?.AwayTeam || inputPayload.AwayTeam || inputData.AwayTeam || parsed.AwayTeam || content.AwayTeam || userMessageJson.AwayTeam || rawJson.AwayTeam || stringContentJson.AwayTeam || {};

  return {
    ...userMessageJson,
    ...rawJson,
    ...stringContentJson,
    ...inputPayload,
    ...parsed,
    ...content,
    ...args,
    matchfixture: fixture,
    Fixture: fixture,
    homeTeam: firstString(args?.homeTeam, args?.home_team, inputPayload.homeTeam, inputData.homeTeam, nestedValue(homeTeamObject, "Name")),
    awayTeam: firstString(args?.awayTeam, args?.away_team, inputPayload.awayTeam, inputData.awayTeam, nestedValue(awayTeamObject, "Name")),
    homePrimaryColor: firstString(args?.homePrimaryColor, args?.home_primary_color, inputPayload.homePrimaryColor, inputData.homePrimaryColor, nestedValue(homeTeamObject, "PrimaryColor")),
    homeSecondaryColor: firstString(args?.homeSecondaryColor, args?.home_secondary_color, inputPayload.homeSecondaryColor, inputData.homeSecondaryColor, nestedValue(homeTeamObject, "SecondaryColor")),
    awayPrimaryColor: firstString(args?.awayPrimaryColor, args?.away_primary_color, inputPayload.awayPrimaryColor, inputData.awayPrimaryColor, nestedValue(awayTeamObject, "PrimaryColor")),
    awaySecondaryColor: firstString(args?.awaySecondaryColor, args?.away_secondary_color, inputPayload.awaySecondaryColor, inputData.awaySecondaryColor, nestedValue(awayTeamObject, "SecondaryColor")),
    outputFolder: firstString(args?.outputFolder, args?.output_folder, inputPayload.outputFolder, inputData.outputFolder) || undefined,
    boardBackground: firstString(args?.boardBackground, args?.board_background, inputPayload.boardBackground, inputData.boardBackground) || undefined,
  };
}

async function runFootbMacAssetsCollectorWorker(args: any, context: ToolExecutionContext) {
  const pythonCommand = String(args?.pythonCommand || process.env.PYTHON || "python");
  const scriptPath = String(
    args?.scriptPath ||
    process.env.FOOTBMAC_WORKER_PATH ||
    "C:\\Users\\raych\\OneDrive\\Documents\\FootbMac Working Dir\\footbmac_assets_collector_worker.py"
  );
  const workingRoot = String(args?.workingDirectory || args?.working_directory || process.env.FOOTBMAC_WORKING_DIR || FOOTBMAC_WORKING_ROOT);
  const workingDirectory = await footbmacSessionWorkingDirectory({ ...args, workingRoot }, context);
  const payload = normalizeFootbMacPayload(args || {});
  payload.outputFolder = workingDirectory;
  payload.workingDirectory = workingDirectory;
  if (!payload.matchfixture && !payload.fixtureId && !payload.fixture_id) {
    throw new Error("footbmac_assets_collector_worker needs a Fixture, matchfixture, fixture, userMessage, or fixtureId.");
  }

  const workerArgs = [
    "-B",
    scriptPath,
    "--output-folder",
    workingDirectory,
    "--input-json",
    JSON.stringify(payload),
  ];
  if (args?.cleanOutput === true || args?.clean_output === true) workerArgs.push("--clean-output");

  const timeoutSeconds = Number(args?.timeoutSeconds || args?.timeout_seconds || 1800);
  const { stdout, stderr } = await execFileAsync(pythonCommand, workerArgs, {
    cwd: workingDirectory,
    env: pythonWorkerEnv(),
    timeout: Math.max(30, timeoutSeconds + 60) * 1000,
    maxBuffer: 1024 * 1024 * 50,
  });
  return {
    ...firstJsonObject(stdout),
    normalizedInput: payload,
    stderr: stderr ? String(stderr).slice(0, 4000) : "",
  };
}

async function runFootbMacAfterFxImportWorker(args: any, context: ToolExecutionContext) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const inputContent = inputPayload.content && typeof inputPayload.content === "object" ? inputPayload.content : {};
  const workerArgs: string[] = [];
  const workingDirectory = firstString(
    args?.workingDirectory,
    args?.working_directory,
    inputData.workingDirectory,
    inputData.working_directory,
    inputData.outputFolder,
    inputContent.workingDirectory,
    inputContent.outputFolder,
    inputPayload.workingDirectory,
    inputPayload.outputFolder,
  ) || await footbmacSessionWorkingDirectory(args || {}, context);
  const optionPairs: [string, any][] = [
    ["--working-directory", workingDirectory],
    ["--after-effects-exe", args?.afterEffectsExe || args?.after_effects_exe || inputData.afterEffectsExe],
    ["--layout", args?.layout || args?.layoutPath || inputData.layout || inputData.layoutPath || inputContent.layout || inputContent.layoutPath || inputContent.layoutJsonPath],
    ["--jsx-output", args?.jsxOutput || args?.jsx_output || inputContent.jsxOutput || inputContent.importJsxOutput],
    ["--project-output", args?.projectOutput || args?.project_output || inputContent.projectOutput || inputContent.projectPath],
    ["--result-output", args?.resultOutput || args?.result_output || inputContent.resultOutput || inputContent.importResultOutput],
    ["--timeout-seconds", args?.timeoutSeconds || args?.timeout_seconds],
  ];
  for (const [flag, value] of optionPairs) {
    if (value !== undefined && value !== null && value !== "") workerArgs.push(flag, String(value));
  }
  if (args?.showAlert === true || args?.show_alert === true) workerArgs.push("--show-alert");
  if (args?.wait === true) workerArgs.push("--wait");
  if (args?.dryRun === true || args?.dry_run === true) workerArgs.push("--dry-run");
  workerArgs.push("--input-json", JSON.stringify({ ...inputPayload, ...args }));
  const result = await runPythonJsonWorker("footbmac_afterfx_import_worker.py", workerArgs, args);
  if (inputContent.movementJsonPath && !result.movementJsonPath) result.movementJsonPath = inputContent.movementJsonPath;
  if (inputContent.applyJsxOutput && !result.applyJsxOutput) result.applyJsxOutput = inputContent.applyJsxOutput;
  if (inputContent.applyResultOutput && !result.applyResultOutput) result.applyResultOutput = inputContent.applyResultOutput;
  if (inputContent.hasMovement !== undefined && result.hasMovement === undefined) result.hasMovement = inputContent.hasMovement;
  if (inputContent.movementCount !== undefined && result.movementCount === undefined) result.movementCount = inputContent.movementCount;
  if (inputContent.skipMovementApply !== undefined && result.skipMovementApply === undefined) result.skipMovementApply = inputContent.skipMovementApply;
  if (result.projectOutput && !result.projectPath) result.projectPath = result.projectOutput;
  return result;
}

async function runFootbMacAfterFxMovementApplier(args: any, context: ToolExecutionContext) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const inputContent = inputPayload.content && typeof inputPayload.content === "object" ? inputPayload.content : {};
  const nestedData = args?.data && typeof args.data === "object" ? args.data : {};
  const previousPayload = inputPayload.previousPayload && typeof inputPayload.previousPayload === "object" ? inputPayload.previousPayload : {};
  const previousData = previousPayload.data && typeof previousPayload.data === "object" ? previousPayload.data : {};
  const workerArgs: string[] = [];
  const workingDirectory = firstString(
    args?.workingDirectory,
    args?.working_directory,
    inputData.workingDirectory,
    inputData.working_directory,
    nestedData.workingDirectory,
    nestedData.working_directory,
    inputContent.workingDirectory,
    inputContent.outputFolder,
    previousData.workingDirectory,
    previousData.outputFolder,
    previousPayload.workingDirectory,
    previousPayload.outputFolder,
    inputPayload.workingDirectory,
    inputPayload.outputFolder,
  ) || await footbmacSessionWorkingDirectory(args || {}, context);
  const movementJsonPath = firstString(
    args?.movementJsonPath,
    args?.movement_json_path,
    inputData.movementJsonPath,
    inputData.movement_json_path,
    nestedData.movementJsonPath,
    nestedData.movement_json_path,
    inputContent.movementJsonPath,
    inputContent.movement_json_path,
    inputPayload.movementJsonPath,
    inputPayload.movement_json_path,
  );
  const hasMovementFlag = args?.hasMovement ?? inputData.hasMovement ?? nestedData.hasMovement ?? inputContent.hasMovement ?? inputPayload.hasMovement;
  const skipMovementApply = args?.skipMovementApply === true
    || inputData.skipMovementApply === true
    || nestedData.skipMovementApply === true
    || inputContent.skipMovementApply === true
    || inputPayload.skipMovementApply === true;
  if (skipMovementApply || hasMovementFlag === false || !movementJsonPath) {
    return {
      status: "SKIPPED_NO_MOVEMENT",
      message: "No movement JSON for this scene; movement apply was skipped.",
      workingDirectory,
      movementJsonPath: movementJsonPath || null,
      hasMovement: hasMovementFlag === undefined ? false : hasMovementFlag,
      skipMovementApply: true,
    };
  }
  const optionPairs: [string, any][] = [
    ["--working-directory", workingDirectory],
    ["--movement-json", movementJsonPath],
    ["--project-path", args?.projectPath || args?.project_path || inputData.projectPath || nestedData.projectPath || inputContent.projectPath || inputContent.projectOutput || previousData.projectPath],
    ["--after-effects-exe", args?.afterEffectsExe || args?.after_effects_exe || inputData.afterEffectsExe || nestedData.afterEffectsExe],
    ["--jsx-output", args?.jsxOutput || args?.jsx_output || inputContent.jsxOutput || inputContent.applyJsxOutput || inputData.applyJsxOutput],
    ["--result-output", args?.resultOutput || args?.result_output || inputContent.resultOutput || inputContent.applyResultOutput || inputData.applyResultOutput],
    ["--timeout-seconds", args?.timeoutSeconds || args?.timeout_seconds],
  ];
  for (const [flag, value] of optionPairs) {
    if (value !== undefined && value !== null && value !== "") workerArgs.push(flag, String(value));
  }
  if (args?.wait === true) workerArgs.push("--wait");
  if (args?.dryRun === true || args?.dry_run === true) workerArgs.push("--dry-run");
  workerArgs.push("--input-json", JSON.stringify({ ...inputPayload, ...args }));
  return runPythonJsonWorker("footbmac_afterfx_movement_applier.py", workerArgs, args);
}

async function runFootbMacAnimationJsonWriter(args: any, context: ToolExecutionContext) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const nestedData = args?.data && typeof args.data === "object" ? args.data : {};
  const workingDirectory = firstString(
    args?.workingDirectory,
    args?.working_directory,
    args?.outputFolder,
    args?.output_folder,
    inputData.workingDirectory,
    inputData.working_directory,
    inputData.outputFolder,
    inputData.output_folder,
    nestedData.workingDirectory,
    nestedData.working_directory,
    nestedData.outputFolder,
    nestedData.output_folder,
    inputPayload.workingDirectory,
    inputPayload.working_directory,
    inputPayload.outputFolder,
    inputPayload.output_folder,
  ) || await footbmacSessionWorkingDirectory(args || {}, context);
  const fileName = firstString(args?.fileName, args?.file_name, inputData.fileName, nestedData.fileName) || "footbmac_movement.json";
  const workerArgs = [
    "--working-directory",
    workingDirectory,
    "--file-name",
    fileName,
    "--input-json",
    JSON.stringify({ ...inputPayload, ...args, workingDirectory }),
  ];
  return runPythonJsonWorker("footbmac_animation_json_writer.py", workerArgs, args);
}

async function runFootbMacScenePromptFeeder(args: any, context: ToolExecutionContext) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const nestedData = args?.data && typeof args.data === "object" ? args.data : {};
  const workingDirectory = firstString(
    args?.workingDirectory,
    args?.working_directory,
    args?.outputFolder,
    args?.output_folder,
    inputData.workingDirectory,
    inputData.working_directory,
    inputData.outputFolder,
    inputData.output_folder,
    nestedData.workingDirectory,
    nestedData.working_directory,
    nestedData.outputFolder,
    nestedData.output_folder,
    inputPayload.workingDirectory,
    inputPayload.working_directory,
    inputPayload.outputFolder,
    inputPayload.output_folder,
  ) || await footbmacSessionWorkingDirectory(args || {}, context);
  const workerArgs = [
    "--working-directory",
    workingDirectory,
  ];
  const inputFile = await writeWorkerInputFile(
    workingDirectory,
    "footbmac_scene_prompt_feeder",
    { ...inputPayload, ...args, workingDirectory },
    context
  );
  workerArgs.push("--input-json-file", inputFile);
  const coordinateContext = firstString(
    args?.coordinateContext,
    args?.coordinate_context,
    inputData.coordinateContext,
    inputData.coordinate_context,
    nestedData.coordinateContext,
    nestedData.coordinate_context,
  );
  if (coordinateContext) workerArgs.push("--coordinate-context", coordinateContext);
  const mode = firstString(args?.mode, args?.feederMode, inputData.mode, inputData.feederMode, nestedData.mode, nestedData.feederMode);
  if (mode) workerArgs.push("--mode", mode);
  return runPythonJsonWorker("footbmac_scene_prompt_feeder.py", workerArgs, args);
}

async function runFootbMacScenePromptFeederBall(args: any, context: ToolExecutionContext) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const nestedData = args?.data && typeof args.data === "object" ? args.data : {};
  const workingDirectory = firstString(
    args?.workingDirectory,
    args?.working_directory,
    args?.outputFolder,
    args?.output_folder,
    inputData.workingDirectory,
    inputData.working_directory,
    inputData.outputFolder,
    inputData.output_folder,
    nestedData.workingDirectory,
    nestedData.working_directory,
    nestedData.outputFolder,
    nestedData.output_folder,
    inputPayload.workingDirectory,
    inputPayload.working_directory,
    inputPayload.outputFolder,
    inputPayload.output_folder,
  ) || await footbmacSessionWorkingDirectory(args || {}, context);
  const mode = firstString(args?.mode, args?.ballMode, args?.ball_mode, inputData.mode, nestedData.mode, "prompt");
  const workerArgs = [
    "--working-directory",
    workingDirectory,
    "--mode",
    mode,
  ];
  const inputFile = await writeWorkerInputFile(
    workingDirectory,
    "footbmac_scene_prompt_feeder_ball",
    { ...inputPayload, ...args, workingDirectory, workflowBranchKey: context.branchKey },
    context
  );
  workerArgs.push("--input-json-file", inputFile);
  return runPythonJsonWorker("footbmac_scene_prompt_feeder_ball.py", workerArgs, args);
}

async function runFootbMacScenePairSplitter(args: any, context: ToolExecutionContext) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const nestedData = args?.data && typeof args.data === "object" ? args.data : {};
  const workingDirectory = firstString(
    args?.workingDirectory,
    args?.working_directory,
    args?.outputFolder,
    args?.output_folder,
    inputData.workingDirectory,
    inputData.working_directory,
    inputData.outputFolder,
    inputData.output_folder,
    nestedData.workingDirectory,
    nestedData.working_directory,
    nestedData.outputFolder,
    nestedData.output_folder,
    inputPayload.workingDirectory,
    inputPayload.working_directory,
    inputPayload.outputFolder,
    inputPayload.output_folder,
  ) || await footbmacSessionWorkingDirectory(args || {}, context);
  const workerArgs = [
    "--working-directory",
    workingDirectory,
    "--movement-duration",
    String(args?.movementDuration || args?.movement_duration || inputData.movementDuration || 2.5),
  ];
  const inputFile = await writeWorkerInputFile(
    workingDirectory,
    "footbmac_scene_pair_splitter",
    { ...inputPayload, ...args, workingDirectory, workflowBranchKey: context.branchKey },
    context
  );
  workerArgs.push("--input-json-file", inputFile);
  const mode = firstString(args?.mode, args?.splitterMode, inputData.mode, inputData.splitterMode, nestedData.mode, nestedData.splitterMode);
  if (mode) workerArgs.push("--mode", mode);
  return runPythonJsonWorker("footbmac_scene_pair_splitter.py", workerArgs, args);
}

async function runFootbMacMp4BatchRenderer(args: any, context: ToolExecutionContext) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const nestedData = args?.data && typeof args.data === "object" ? args.data : {};
  const workingDirectory = firstString(
    args?.workingDirectory,
    args?.working_directory,
    args?.outputFolder,
    args?.output_folder,
    inputData.workingDirectory,
    inputData.working_directory,
    inputData.outputFolder,
    inputData.output_folder,
    nestedData.workingDirectory,
    nestedData.working_directory,
    nestedData.outputFolder,
    nestedData.output_folder,
    inputPayload.workingDirectory,
    inputPayload.working_directory,
    inputPayload.outputFolder,
    inputPayload.output_folder,
  ) || await footbmacSessionWorkingDirectory(args || {}, context);
  const workerArgs = [
    "--working-directory",
    workingDirectory,
    "--input-json",
    JSON.stringify({ ...inputPayload, ...args, workingDirectory }),
  ];
  const optionPairs: [string, any][] = [
    ["--output-directory", args?.outputDirectory || args?.output_directory || inputData.outputDirectory || nestedData.outputDirectory],
    ["--expected-scene-count", args?.expectedSceneCount || args?.expected_scene_count || inputData.expectedSceneCount || nestedData.expectedSceneCount],
    ["--wait-timeout-seconds", args?.waitTimeoutSeconds || args?.wait_timeout_seconds],
    ["--poll-seconds", args?.pollSeconds || args?.poll_seconds],
    ["--stable-seconds", args?.stableSeconds || args?.stable_seconds],
    ["--width", args?.width],
    ["--height", args?.height],
    ["--fps", args?.fps],
    ["--crf", args?.crf],
    ["--preset", args?.preset],
    ["--scene-duration-seconds", args?.sceneDurationSeconds || args?.scene_duration_seconds],
    ["--hold-last-frame-seconds", args?.holdLastFrameSeconds || args?.hold_last_frame_seconds],
    ["--movement-duration-seconds", args?.movementDurationSeconds || args?.movement_duration_seconds],
    ["--supersampling", args?.supersampling],
    ["--easing", args?.easing],
    ["--ffmpeg-path", args?.ffmpegPath || args?.ffmpeg_path],
  ];
  for (const [flag, value] of optionPairs) {
    if (value !== undefined && value !== null && value !== "") workerArgs.push(flag, String(value));
  }
  return runPythonJsonWorker("footbmac_mp4_batch_renderer.py", workerArgs, args);
}

const FOOTBMAC_SOURCE_PAGES = [
  {
    source: "RotoWire",
    sourceName: "RotoWire Preview Page",
    platform: "Web",
    baseUrl: "https://rotowire.com",
    score: 9,
    pageType: "preview",
    searchTemplates: [
      "site:rotowire.com soccer {HomeTeam} {AwayTeam} {Competition} {Year} preview lineups",
      "site:rotowire.com soccer {HomeTeam} {AwayTeam} {Competition} {Year} expected lineups",
    ],
  },
  {
    source: "RotoWire",
    sourceName: "RotoWire Recap Page",
    platform: "Web",
    baseUrl: "https://rotowire.com",
    score: 9,
    pageType: "match_report",
    searchTemplates: [
      "site:rotowire.com soccer {HomeTeam} {AwayTeam} {Competition} {Year} recap",
      "site:rotowire.com soccer {HomeTeam} {AwayTeam} {Competition} {Year} report",
    ],
  },
  {
    source: "Opta Analyst",
    sourceName: "Opta Analyst Stats Analysis Page",
    platform: "Web",
    baseUrl: "https://theanalyst.com",
    score: 8,
    pageType: "stats_analysis",
    searchTemplates: [
      "site:theanalyst.com {HomeTeam} {AwayTeam} {Competition} {Year} analysis stats",
      "site:theanalyst.com {HomeTeam} {AwayTeam} {Competition} {Year} tactical analysis",
      "site:theanalyst.com {HomeTeam} {AwayTeam} {Competition} {Year} preview prediction",
    ],
  },
  {
    source: "Squawka",
    sourceName: "Squawka Stats Analysis Page",
    platform: "Web",
    baseUrl: "https://squawka.com",
    score: 6,
    pageType: "stats_analysis",
    searchTemplates: [
      "site:squawka.com {HomeTeam} {AwayTeam} {Competition} {Year} stats analysis",
      "site:squawka.com {HomeTeam} {AwayTeam} {Competition} {Year} player ratings facts",
    ],
  },
  {
    source: "NBC News",
    sourceName: "NBC News Live Blog Page",
    platform: "Web",
    baseUrl: "https://nbcnews.com",
    score: 5,
    pageType: "live_commentary",
    searchTemplates: [
      "site:nbcnews.com {HomeTeam} {AwayTeam} {Competition} {Year} live blog soccer",
      "site:nbcnews.com {HomeTeam} {AwayTeam} {Competition} {Year} match report soccer",
    ],
  },
  {
    source: "Flashscore",
    sourceName: "Flashscore Summary Page",
    platform: "Web",
    baseUrl: "https://flashscore.com",
    score: 5,
    pageType: "stats_match_centre",
    searchTemplates: [
      "site:flashscore.com {HomeTeam} {AwayTeam} {Competition} {Year} summary",
      "site:flashscore.com {HomeTeam} {AwayTeam} {Competition} {Year} lineups stats",
    ],
  },
  {
    source: "ESPN",
    sourceName: "ESPN Live Blog Page",
    platform: "Web",
    baseUrl: "https://espn.co.uk",
    score: 5,
    pageType: "live_commentary",
    searchTemplates: [
      "site:espn.co.uk/football {HomeTeam} {AwayTeam} {Competition} {Year} live blog",
      "site:espn.co.uk/football {HomeTeam} {AwayTeam} {Competition} {Year} gamecast lineups",
      "site:espn.co.uk/football {HomeTeam} {AwayTeam} {Competition} {Year} report recap",
    ],
  },
  {
    source: "BBC Sport",
    sourceName: "BBC Sport Live Page",
    platform: "Web",
    baseUrl: "https://bbc.co.uk",
    score: 4,
    pageType: "live_commentary",
    searchTemplates: [
      "site:bbc.co.uk/sport/football {HomeTeam} {AwayTeam} {Competition} {Year} live",
      "site:bbc.co.uk/sport/football {HomeTeam} {AwayTeam} {Competition} {Year} report",
      "site:bbc.co.uk/sport/football {HomeTeam} {AwayTeam} {Competition} {Year} analysis ratings",
    ],
  },
  {
    source: "Al Jazeera",
    sourceName: "Al Jazeera Live Blog Page",
    platform: "Web",
    baseUrl: "https://aljazeera.com",
    score: 4,
    pageType: "live_commentary",
    searchTemplates: [
      "site:aljazeera.com/sports/liveblog {HomeTeam} {AwayTeam} {Competition} {Year} live",
      "site:aljazeera.com/sports {HomeTeam} {AwayTeam} {Competition} {Year} match report",
      "site:aljazeera.com/sports {HomeTeam} {AwayTeam} {Competition} {Year} key takeaways analysis",
    ],
  },
  {
    source: "SBS News",
    sourceName: "SBS News Live Blog Page",
    platform: "Web",
    baseUrl: "https://sbs.com.au",
    score: 4,
    pageType: "live_commentary",
    searchTemplates: [
      "site:sbs.com.au {HomeTeam} {AwayTeam} {Competition} {Year} live blog",
      "site:sbs.com.au {HomeTeam} {AwayTeam} {Competition} {Year} match report",
    ],
  },
  {
    source: "Fox Sports",
    sourceName: "Fox Sports Live Page",
    platform: "Web",
    baseUrl: "https://foxsports.com",
    score: 4,
    pageType: "live_commentary",
    searchTemplates: [
      "site:foxsports.com/soccer {HomeTeam} {AwayTeam} {Competition} {Year} live",
      "site:foxsports.com/soccer {HomeTeam} {AwayTeam} {Competition} {Year} recap report",
    ],
  },
  {
    source: "Yahoo Sports",
    sourceName: "Yahoo Sports Live Updates Page",
    platform: "Web",
    baseUrl: "https://yahoo.com",
    score: 4,
    pageType: "live_commentary",
    searchTemplates: [
      "site:yahoo.com/sports {HomeTeam} {AwayTeam} {Competition} {Year} live updates soccer",
      "site:yahoo.com/sports {HomeTeam} {AwayTeam} {Competition} {Year} recap report soccer",
    ],
  },
  {
    source: "WhoScored",
    sourceName: "WhoScored Match Centre Page",
    platform: "Web",
    baseUrl: "https://whoscored.com",
    score: 2,
    pageType: "stats_match_centre",
    searchTemplates: [
      "site:whoscored.com {HomeTeam} {AwayTeam} {Competition} {Year} match centre",
      "site:whoscored.com {HomeTeam} {AwayTeam} {Competition} {Year} statistics ratings",
      "site:whoscored.com {HomeTeam} {AwayTeam} {Competition} {Year} preview",
    ],
  },
  {
    source: "Sofascore",
    sourceName: "Sofascore Match Page",
    platform: "Web",
    baseUrl: "https://sofascore.com",
    score: 1,
    pageType: "stats_match_centre",
    searchTemplates: [
      "site:sofascore.com {HomeTeam} {AwayTeam} {Competition} {Year}",
      "site:sofascore.com {HomeTeam} {AwayTeam} {Competition} {Year} lineups formation",
      "site:sofascore.com {HomeTeam} {AwayTeam} {Competition} {Year} statistics ratings",
    ],
  },
  {
    source: "FotMob",
    sourceName: "FotMob Match Page",
    platform: "Web",
    baseUrl: "https://fotmob.com",
    score: 1,
    pageType: "stats_match_centre",
    searchTemplates: [
      "site:fotmob.com {HomeTeam} {AwayTeam} {Competition} {Year} match",
      "site:fotmob.com {HomeTeam} {AwayTeam} {Competition} {Year} lineups stats",
    ],
  },
  {
    source: "Reddit r/soccer",
    sourceName: "Reddit r/soccer Match Thread",
    platform: "Reddit",
    baseUrl: "https://reddit.com",
    score: 3,
    pageType: "community_thread",
    searchTemplates: [
      "site:reddit.com/r/soccer {HomeTeam} {AwayTeam} {Competition} {Year} match thread",
      "site:reddit.com/r/soccer {HomeTeam} {AwayTeam} {Competition} {Year} post match thread",
    ],
  },
];

const EVENT_WORDS = [
  "goal", "scores", "scored", "shot", "save", "saved", "chance", "miss", "foul", "yellow card",
  "red card", "substitution", "substitute", "corner", "free-kick", "free kick", "penalty", "var",
  "offside", "kick-off", "kickoff", "half-time", "half time", "full-time", "full time",
];

const ANALYSIS_WORDS = [
  "formation", "press", "pressed", "pressing", "buildup", "build-up", "possession", "transition",
  "counter", "shape", "block", "defensive", "midfield", "wide", "flank", "overload", "line",
  "tactical", "tactics", "momentum", "xg", "expected goals", "set piece", "set-piece",
];

function uniqueArray(values: string[]) {
  return Array.from(new Set(values.filter(Boolean)));
}

function escapeRegExp(value: string) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizedText(value: any) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripKnownFixtureTail(value: string, competition: string, year: string) {
  let result = String(value || "").trim();
  for (const part of [competition, year]) {
    if (!part) continue;
    result = result.replace(new RegExp("\\b" + escapeRegExp(part) + "\\b", "ig"), " ");
  }
  return result.replace(/\s+/g, " ").trim();
}

function parseFixtureFromArgs(args: any) {
  const inputPayload = args?.inputPayload && typeof args.inputPayload === "object" ? args.inputPayload : {};
  const inputData = inputPayload.data && typeof inputPayload.data === "object" ? inputPayload.data : {};
  const fixturePrompt = firstString(args?.fixturePrompt, args?.prompt, args?.userMessage, inputPayload.userMessage, inputData.fixturePrompt);
  const competition = firstString(args?.Competition, args?.competition, inputData.Competition, inputData.competition);
  const year = firstString(args?.Year, args?.year, inputData.Year, inputData.year);
  let fixture = firstString(args?.Fixture, args?.fixture, args?.matchfixture, inputData.Fixture, inputData.fixture, inputData.matchfixture);
  let homeTeam = firstString(args?.homeTeam, args?.HomeTeam?.Name, args?.HomeTeam, inputData.homeTeam, nestedValue(inputData.HomeTeam, "Name"));
  let awayTeam = firstString(args?.awayTeam, args?.AwayTeam?.Name, args?.AwayTeam, inputData.awayTeam, nestedValue(inputData.AwayTeam, "Name"));
  const parseSource = fixture || fixturePrompt;
  if ((!homeTeam || !awayTeam) && parseSource) {
    const cleaned = stripKnownFixtureTail(parseSource, competition, year);
    const match = cleaned.match(/^(.+?)\s+(?:vs\.?|v\.?|versus)\s+(.+?)$/i);
    if (match) {
      homeTeam = homeTeam || match[1].trim();
      awayTeam = awayTeam || match[2].trim();
      fixture = fixture || `${homeTeam} vs ${awayTeam}`;
    }
  }
  if (!fixture && homeTeam && awayTeam) fixture = `${homeTeam} vs ${awayTeam}`;
  return { fixturePrompt, Fixture: fixture, Competition: competition, Year: year, homeTeam, awayTeam };
}

function interpolateSearchTemplate(template: string, fixture: ReturnType<typeof parseFixtureFromArgs>) {
  const values: Record<string, string> = {
    Fixture: fixture.Fixture,
    Competition: fixture.Competition,
    Year: fixture.Year,
    HomeTeam: fixture.homeTeam,
    AwayTeam: fixture.awayTeam,
  };
  return String(template || "")
    .replace(/\{(Fixture|Competition|Year|HomeTeam|AwayTeam)\}/g, (_match, key) => values[key] || "")
    .replace(/\s+/g, " ")
    .trim();
}

function footbmacPlannerFilters(args: any) {
  const includeValues = [
    ...(Array.isArray(args?.includeSources) ? args.includeSources : []),
    ...(Array.isArray(args?.include_sources) ? args.include_sources : []),
    ...(Array.isArray(args?.sourceRoots) ? args.sourceRoots : []),
    ...(Array.isArray(args?.source_roots) ? args.source_roots : []),
    args?.sourceRoot,
    args?.source_root,
    args?.sourceId,
    args?.source_id,
    args?.rootUrl,
    args?.root_url,
    args?.baseUrl,
    args?.base_url,
  ];
  const pageProfileValues = [
    ...(Array.isArray(args?.pageProfiles) ? args.pageProfiles : []),
    ...(Array.isArray(args?.page_profiles) ? args.page_profiles : []),
    ...(Array.isArray(args?.pageProfileIds) ? args.pageProfileIds : []),
    ...(Array.isArray(args?.page_profile_ids) ? args.page_profile_ids : []),
    args?.pageProfile,
    args?.page_profile,
    args?.pageProfileId,
    args?.page_profile_id,
  ];
  return {
    include: new Set(includeValues.map((item: any) => normalizedText(item)).filter(Boolean)),
    pageProfiles: new Set(pageProfileValues.map((item: any) => normalizedText(item)).filter(Boolean)),
    exclude: new Set([
      ...(Array.isArray(args?.excludeSources) ? args.excludeSources : []),
      ...(Array.isArray(args?.exclude_sources) ? args.exclude_sources : []),
    ].map((item: any) => normalizedText(item)).filter(Boolean)),
  };
}

function sourcePageMatchesFilter(page: any, filters: ReturnType<typeof footbmacPlannerFilters>) {
  const include = filters.include;
  const profileInclude = filters.pageProfiles;
  const sourceKeys = [
    page.source,
    page.sourceName,
    page.sourceId,
    page.baseUrl,
    page.sourceGroup,
  ].map(normalizedText).filter(Boolean);
  const profileKeys = [
    page.sourcePageProfileId,
    page.sourceName,
    page.profileName,
  ].map(normalizedText).filter(Boolean);
  if (filters.exclude.size && sourceKeys.some((key) => filters.exclude.has(key))) return false;
  if (profileInclude.size && !profileKeys.some((key) => profileInclude.has(key))) return false;
  if (include.size && !sourceKeys.some((key) => include.has(key))) return false;
  return true;
}

async function loadFootbMacSourcePageProfiles(args: any) {
  const preferSql = args?.useSqlProfiles !== false && args?.use_sql_profiles !== false;
  if (!preferSql) return { pages: FOOTBMAC_SOURCE_PAGES, source: "hardcoded", error: "" };
  try {
    const footbmacPrisma = getFootbMacPrisma();
    const rows = await footbmacPrisma.footbMacSourcePageProfile.findMany({
      where: { isActive: true },
      include: { source: true, pageType: true },
      orderBy: [{ priority: "desc" }, { profileName: "asc" }],
    });
    const pages = rows.map((row: any) => ({
      source: row.source?.name || row.sourceId,
      sourceId: row.sourceId,
      sourceName: row.profileName,
      profileName: row.profileName,
      sourcePageProfileId: row.id,
      platform: row.source?.platform || "Web",
      baseUrl: row.source?.baseUrl || "",
      sourceGroup: row.source?.sourceGroup || "",
      score: row.priority,
      pageType: row.pageTypeId,
      pageTypeLabel: row.pageType?.label || row.pageTypeId,
      searchTemplates: Array.isArray(row.searchTemplates) ? row.searchTemplates : [],
      acceptWhen: row.acceptWhen,
      rejectWhen: row.rejectWhen,
      fetchStrategy: row.fetchStrategy,
      notes: row.notes,
    }));
    return { pages, source: "FootbMacLab", error: "" };
  } catch (error: any) {
    return { pages: FOOTBMAC_SOURCE_PAGES, source: "hardcoded_fallback", error: error?.message || String(error) };
  }
}

async function runFootbMacSourceQueryPlanner(args: any) {
  const fixture = parseFixtureFromArgs(args || {});
  const profileSource = await loadFootbMacSourcePageProfiles(args || {});
  const filters = footbmacPlannerFilters(args || {});
  const maxQueriesPerSource = Math.max(1, Math.min(10, Number(args?.maxQueriesPerSource || args?.max_queries_per_source || 3)));
  const perSourceCounts = new Map<string, number>();
  const pages = [];
  for (const page of profileSource.pages as any[]) {
    const sourceKey = normalizedText(page.source);
    if (!sourcePageMatchesFilter(page, filters)) continue;
    const used = perSourceCounts.get(sourceKey) || 0;
    if (used >= maxQueriesPerSource) continue;
    const searchQueries = uniqueArray((page.searchTemplates || []).map((template: string) => interpolateSearchTemplate(template, fixture))).filter(Boolean);
    if (!searchQueries.length) continue;
    perSourceCounts.set(sourceKey, used + searchQueries.length);
    pages.push({
      ...page,
      searchQueries: searchQueries.slice(0, Math.max(1, maxQueriesPerSource - used)),
      acceptWhen: page.acceptWhen || "Exact fixture page with both teams and matching Competition/Year/date context.",
      rejectWhen: page.rejectWhen || "Wrong fixture, generic tag page, preview when post-match evidence is required, or page date is more than 4 weeks before today's date.",
    });
  }
  const missingRequired = ["Fixture", "Competition", "Year"].filter((field) => !fixture[field as keyof typeof fixture]);
  return {
    status: missingRequired.length ? "NEEDS_FIXTURE_FIELDS" : "READY",
    missingRequired,
    fixture,
    profileSource: profileSource.source,
    profileLoadError: profileSource.error || undefined,
    activeFilters: {
      includeSources: Array.from(filters.include),
      pageProfiles: Array.from(filters.pageProfiles),
      excludeSources: Array.from(filters.exclude),
    },
    sourcePageCount: pages.length,
    queryCount: pages.reduce((sum, page) => sum + page.searchQueries.length, 0),
    pages,
  };
}

function decodeHtmlEntities(value: string) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_match, code) => {
      const numeric = Number(code);
      return Number.isFinite(numeric) ? String.fromCodePoint(numeric) : "";
    })
    .replace(/&#x([a-f0-9]+);/gi, (_match, code) => {
      const numeric = Number.parseInt(code, 16);
      return Number.isFinite(numeric) ? String.fromCodePoint(numeric) : "";
    });
}

function extractHtmlTitle(html: string) {
  const match = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? cleanFootbMacText(decodeHtmlEntities(match[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()) : "";
}

function htmlToReadableText(html: string) {
  const withoutNoise = String(html || "")
    .replace(/<head[\s\S]*?<\/head>/gi, "\n")
    .replace(/<script[\s\S]*?<\/script>/gi, "\n")
    .replace(/<style[\s\S]*?<\/style>/gi, "\n")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "\n")
    .replace(/<svg[\s\S]*?<\/svg>/gi, "\n")
    .replace(/<!--[\s\S]*?-->/g, "\n")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h1|h2|h3|h4|h5|h6|tr|td|th|section|article|header|footer|time)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const decoded = cleanFootbMacText(decodeHtmlEntities(withoutNoise));
  const lines = decoded
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line && !/^(advertisement|cookies?|subscribe|sign in|log in)$/i.test(line));
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function cleanFootbMacText(value: any) {
  return String(value || "")
    .replace(/\u00e2\u20ac\u201c/g, "-")
    .replace(/\u00e2\u20ac\u0093/g, "-")
    .replace(/\u00e2\u20ac\u201d/g, "-")
    .replace(/\u00e2\u20ac\u009d/g, "-")
    .replace(/\u00e2\u20ac\u2122/g, "'")
    .replace(/\u00e2\u20ac\u02dc/g, "'")
    .replace(/\u00e2\u20ac\u0153/g, '"')
    .replace(/\u00e2\u20ac\u009c/g, '"')
    .replace(/\u00e2\u0080\u0099/g, "'")
    .replace(/\u00e2\u0080\u0098/g, "'")
    .replace(/\u00e2\u0080\u009c/g, '"')
    .replace(/\u00e2\u0080\u009d/g, '"')
    .replace(/\u00e2\u0080\u0093/g, "-")
    .replace(/\u00e2\u0080\u0094/g, "-")
    .replace(/\u00c3\u00a1/g, "a")
    .replace(/\u00c3\u0081/g, "A")
    .replace(/\u00c3\u00a9/g, "e")
    .replace(/\u00c3\u0089/g, "E")
    .replace(/\u00c3\u00ad/g, "i")
    .replace(/\u00c3\u008d/g, "I")
    .replace(/\u00c3\u00b3/g, "o")
    .replace(/\u00c3\u0093/g, "O")
    .replace(/\u00c3\u00ba/g, "u")
    .replace(/\u00c3\u009a/g, "U")
    .replace(/\u00c3\u00b1/g, "n")
    .replace(/\u00c3\u0091/g, "N")
    .replace(/\u00c3\u00a7/g, "c")
    .replace(/\u00c3\u00b6/g, "o")
    .replace(/\u00c3\u00bc/g, "u")
    .replace(/\u00c2\u00a0/g, " ")
    .replace(/\s+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function mainArticleText(value: any) {
  const text = cleanFootbMacText(value);
  const markers = [
    "\nThis post is for paying subscribers only",
    "\nSubscribe now",
    "\nTopics\n",
    "\nRead More\n",
  ];
  const end = markers
    .map((marker) => text.indexOf(marker))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0];
  return typeof end === "number" ? text.slice(0, end).trim() : text;
}

function textToSegments(text: string) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .flatMap((line) => {
      const trimmed = line.trim();
      if (trimmed.length <= 280) return [trimmed];
      return trimmed.split(/(?<=[.!?])\s+/g);
    })
    .map((line) => line.trim())
    .filter((line) => line.length >= 28 && line.length <= 420);
  return lines;
}

function shortenQuote(segment: string, maxChars = 240) {
  const clean = cleanFootbMacText(segment).replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const clipped = clean.slice(0, maxChars);
  const lastSpace = clipped.lastIndexOf(" ");
  return (lastSpace > 80 ? clipped.slice(0, lastSpace) : clipped).trim();
}

function hasAnyWord(text: string, words: string[]) {
  const lower = normalizedText(text);
  return words.some((word) => lower.includes(normalizedText(word)));
}

function extractMinute(text: string) {
  const match = String(text || "").match(/\b(\d{1,3}(?:\+\d{1,2})?)\s*(?:'|’|min|minute)\b/i);
  return match ? match[1] : null;
}

function eventTypeFromText(text: string) {
  const lower = normalizedText(text);
  if (lower.includes("goal") || lower.includes("scores") || lower.includes("scored") || lower.includes("equaliser")) return "goal";
  if (lower.includes("penalty")) return "penalty";
  if (lower.includes("red card")) return "red_card";
  if (lower.includes("yellow card")) return "yellow_card";
  if (lower.includes("substitution") || lower.includes("substitute") || lower.includes("replaced") || lower.includes("made way") || lower.includes("came on") || lower.includes("come on") || lower.includes("introduced")) return "substitution";
  if (lower.includes("save")) return "save";
  if (lower.includes("shot")) return "shot";
  if (lower.includes("corner")) return "corner";
  if (lower.includes("offside")) return "offside";
  if (lower.split(" ").includes("var")) return "var";
  if (lower.includes("half time") || lower.includes("half-time")) return "halftime";
  if (lower.includes("full time") || lower.includes("full-time")) return "fulltime";
  if (lower.includes("chance") || lower.includes("miss")) return "chance";
  if (lower.includes("foul")) return "foul";
  return "other";
}

function themeFromText(text: string) {
  const lower = normalizedText(text);
  if (lower.includes("formation")) return "formation";
  if (lower.includes("press")) return "pressing";
  if (lower.includes("build up") || lower.includes("buildup")) return "buildup";
  if (lower.includes("transition") || lower.includes("counter")) return "transition";
  if (lower.includes("chance") || lower.includes("shot") || lower.includes("xg") || lower.includes("expected goals")) return "chance_creation";
  if (lower.includes("defensive") || lower.includes("block") || lower.includes("shape")) return "defensive_shape";
  if (lower.includes("substitution") || lower.includes("substitute")) return "substitution_impact";
  if (lower.includes("momentum")) return "momentum";
  if (lower.includes("set piece") || lower.includes("set-piece") || lower.includes("corner") || lower.includes("free kick")) return "set_piece";
  return "other";
}

function teamFromText(text: string, fixture: ReturnType<typeof parseFixtureFromArgs>) {
  const lower = normalizedText(text);
  const homeKey = fixture.homeTeam ? normalizedText(fixture.homeTeam) : "";
  const awayKey = fixture.awayTeam ? normalizedText(fixture.awayTeam) : "";
  const homeIndex = homeKey ? lower.indexOf(homeKey) : -1;
  const awayIndex = awayKey ? lower.indexOf(awayKey) : -1;
  if (homeIndex >= 0 && awayIndex >= 0) return homeIndex <= awayIndex ? fixture.homeTeam : fixture.awayTeam;
  if (homeIndex >= 0) return fixture.homeTeam;
  if (awayIndex >= 0) return fixture.awayTeam;
  return null;
}

function timeAnchorFromText(text: string) {
  const minute = extractMinute(text);
  if (minute) return minute;
  const lower = normalizedText(text);
  const phrases = [
    "opening whistle",
    "just before half time",
    "just before halftime",
    "just after the break",
    "just after break",
    "before the hour mark",
    "just after the hour mark",
    "after the hour mark",
    "about 13 minutes later",
    "regular time",
    "first half of extra time",
    "second half of extra time",
    "extra time",
    "penalty shootout",
    "full time",
    "fulltime",
  ];
  return phrases.find((phrase) => lower.includes(normalizedText(phrase))) || null;
}

function phaseFromText(text: string, minute?: string | null, fallback = "full_match") {
  const numericMinute = minute ? Number(String(minute).split("+")[0]) : NaN;
  if (Number.isFinite(numericMinute)) {
    if (numericMinute <= 15) return "opening";
    if (numericMinute < 45) return "first_half";
    if (numericMinute < 70) return "second_half";
    if (numericMinute <= 90) return "closing";
    if (numericMinute <= 105) return "extra_time_1";
    if (numericMinute <= 120) return "extra_time_2";
  }
  const lower = normalizedText(text);
  if (lower.includes("penalty shootout")) return "penalty_shootout";
  if (lower.includes("second half of extra time")) return "extra_time_2";
  if (lower.includes("first half of extra time") || lower.includes("extra time")) return "extra_time_1";
  if (lower.includes("just before half time") || lower.includes("first half")) return "first_half";
  if (lower.includes("half time") || lower.includes("halftime")) return "halftime";
  if (lower.includes("just after the break") || lower.includes("after the break") || lower.includes("hour mark")) return "second_half";
  if (lower.includes("late") || lower.includes("regular time")) return "closing";
  if (lower.includes("opening whistle") || lower.includes("opening")) return "opening";
  if (lower.includes("lineup") || lower.includes("lineups") || lower.includes("formation") || lower.includes("set up")) return "pre_match";
  if (lower.includes("scoreline") || lower.includes("throughout") || lower.includes("during the match")) return "full_match";
  return fallback;
}

function analysisTypeFromText(text: string) {
  const lower = normalizedText(text);
  if (lower.includes("xg") || lower.includes("expected goals") || lower.includes("shot") || lower.includes("possession") || lower.includes("scoreline")) return "context_stats";
  if (lower.includes("build up") || lower.includes("buildup") || lower.includes("progression") || lower.includes("progressive") || lower.includes("positional rotation")) return "buildup";
  if (lower.includes("press") || lower.includes("block") || lower.includes("defensive") || lower.includes("marked") || lower.includes("compact")) return "pressing_defensive_shape";
  if (lower.includes("lineup") || lower.includes("lineups") || lower.includes("formation") || lower.includes("shape") || lower.includes("set up")) return "formation_structure";
  if (lower.includes("transition") || lower.includes("counter") || lower.includes("long ball") || lower.includes("in behind")) return "transition";
  if (lower.includes("chance") || lower.includes("opportunit") || lower.includes("final third") || lower.includes("attack between the lines") || lower.includes("target")) return "chance_creation";
  if (lower.includes("set piece") || lower.includes("set-piece") || lower.includes("corner") || lower.includes("free kick")) return "set_piece";
  if (lower.includes("substitution") || lower.includes("substitute") || lower.includes("replaced") || lower.includes("came on") || lower.includes("made way")) return "substitution_adjustment";
  return "tactical_takeaway";
}

function isLikelyMatchEventSegment(text: string) {
  const lower = normalizedText(text);
  if (lower.includes("goalscorer") || lower.includes("assist provider")) return false;
  const hasEventWord = hasAnyWord(text, EVENT_WORDS) || lower.includes("replaced") || lower.includes("made way") || lower.includes("came on") || lower.includes("come on") || lower.includes("introduced") || lower.includes("equaliser");
  if (!hasEventWord) return false;
  if (extractMinute(text)) return true;
  if (timeAnchorFromText(text)) return true;
  if (/\b\d+\s*-\s*\d+\b/.test(String(text || "")) && (lower.includes("scoreline") || lower.includes("final"))) return true;
  if (lower.includes("substitution") || lower.includes("replaced") || lower.includes("made way") || lower.includes("came on") || lower.includes("come on") || lower.includes("introduced")) return true;
  if ((lower.includes("scored") || lower.includes("equaliser")) && !lower.includes("goalscorer")) return true;
  return false;
}

function isLowValueAnalysisHeading(text: string) {
  const lower = normalizedText(text);
  if (!lower) return true;
  if (lower.startsWith("2026 world cup analysis")) return true;
  if (lower === "tactical analysis" || lower === "match analysis" || lower === "player analysis" || lower === "data analysis") return true;
  if (lower.startsWith("this world cup tactical analysis")) return true;
  if (lower.includes("fantasty football") || lower.startsWith("topics")) return true;
  if (lower.includes(" vs ") && lower.includes("tactical analysis") && lower.length < 120) return true;
  if (lower.includes("lineups formations") && lower.length < 80) return true;
  return false;
}

function termHit(text: string, term: string) {
  const normalized = normalizedText(term);
  if (!normalized) return false;
  const haystack = normalizedText(text);
  if (haystack.includes(normalized)) return true;
  const words = normalized.split(" ").filter((word) => word.length > 2);
  return words.length > 0 && words.every((word) => haystack.includes(word));
}

function extractPageDate(html: string, text: string) {
  const htmlText = String(html || "");
  const patterns = [
    /<meta[^>]+(?:property|name)=["'](?:article:published_time|date|pubdate|publishdate|dc\.date)["'][^>]+content=["']([^"']+)["']/i,
    /<time[^>]+datetime=["']([^"']+)["']/i,
    /\b(20\d{2}-\d{2}-\d{2})\b/,
  ];
  for (const pattern of patterns) {
    const match = htmlText.match(pattern) || String(text || "").match(pattern);
    if (!match) continue;
    const date = new Date(match[1]);
    if (!Number.isNaN(date.valueOf())) return date.toISOString();
  }
  return null;
}

function classifyPageType(pageType: string, url: string, title: string, text: string) {
  if (pageType) return pageType;
  const scope = normalizedText([url, title, text.slice(0, 2000)].join(" "));
  if (scope.includes("live") || scope.includes("commentary")) return "live_commentary";
  if (scope.includes("analysis") || scope.includes("tactical") || scope.includes("tactics")) return "tactical_analysis";
  if (scope.includes("match centre") || scope.includes("gamecast") || scope.includes("stats") || scope.includes("statistics")) return "stats_match_centre";
  if (scope.includes("lineups") || scope.includes("line ups") || scope.includes("formation")) return "lineups_formations";
  if (scope.includes("preview") || scope.includes("prediction")) return "preview";
  if (scope.includes("report") || scope.includes("recap")) return "match_report";
  return "unknown";
}

function quoteCandidatesFromText(text: string, fixture: ReturnType<typeof parseFixtureFromArgs>, sourceName: string, sourceUrl: string, maxQuoteCandidates: number) {
  const candidates: any[] = [];
  const seen = new Set<string>();
  for (const segment of textToSegments(text)) {
    const minute = extractMinute(segment);
    const eventHit = isLikelyMatchEventSegment(segment);
    const analysisHit = hasAnyWord(segment, ANALYSIS_WORDS);
    if (!eventHit && !analysisHit) continue;
    const quoteText = shortenQuote(segment);
    const key = normalizedText(quoteText);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      source: sourceName,
      sourceUrl,
      minute,
      eventType: eventHit ? eventTypeFromText(segment) : null,
      theme: analysisHit ? themeFromText(segment) : null,
      team: teamFromText(segment, fixture),
      quoteText,
      evidenceSummaryHint: quoteText,
    });
    if (candidates.length >= maxQuoteCandidates) break;
  }
  return candidates;
}

const FOOTBMAC_STRUCTURED_KEYS = [
  "MatchMetadata",
  "TeamSheets",
  "MatchEvents",
  "AnalysisBlocks",
  "StatsBlocks",
  "VisualEvidence",
  "RawSourceText",
  "SourceAudit",
];

function emptyFootbMacStructuredRecords() {
  return {
    MatchMetadata: [] as any[],
    TeamSheets: [] as any[],
    MatchEvents: [] as any[],
    AnalysisBlocks: [] as any[],
    StatsBlocks: [] as any[],
    VisualEvidence: [] as any[],
    RawSourceText: [] as any[],
    SourceAudit: [] as any[],
  };
}

function structuredRecordCounts(records: Record<string, any[]>) {
  return Object.fromEntries(FOOTBMAC_STRUCTURED_KEYS.map((key) => [key, Array.isArray(records?.[key]) ? records[key].length : 0]));
}

function structuredRecordPackets(records: Record<string, any[]>) {
  return {
    MatchMetadata: (records.MatchMetadata || []).slice(0, 2),
    TeamSheets: (records.TeamSheets || []).slice(0, 4),
    MatchEvents: (records.MatchEvents || []).slice(0, 5),
    AnalysisBlocks: (records.AnalysisBlocks || []).slice(0, 5),
    StatsBlocks: (records.StatsBlocks || []).slice(0, 6),
    VisualEvidence: (records.VisualEvidence || []).slice(0, 2),
    RawSourceText: (records.RawSourceText || []).slice(0, 1).map((raw: any) => {
      const { text, usableText, textPacket, ...packetRaw } = raw || {};
      return {
        ...packetRaw,
        textPacket: String(textPacket || text || "").slice(0, 300),
      };
    }),
    SourceAudit: (records.SourceAudit || []).slice(0, 4),
  };
}

function structuredRecordsForReturn(records: Record<string, any[]>) {
  return {
    ...records,
    RawSourceText: (records.RawSourceText || []).map((raw: any) => {
      const { text, usableText, ...packetRaw } = raw || {};
      return {
        ...packetRaw,
        textPacket: String(raw?.textPacket || text || "").slice(0, FOOTBMAC_TEXT_PACKET_CHARS),
      };
    }),
  };
}

function rawTextReadPlan(records: Record<string, any[]>) {
  const sources = (records.RawSourceText || []).map((raw: any, index: number) => {
    const packetCount = Math.max(0, Number(raw?.textPacketCount || 0));
    const packetSizeChars = Number(raw?.textPacketCharSize || FOOTBMAC_TEXT_PACKET_CHARS);
    const deliveredPacketIndexes = packetCount ? [1] : [];
    const pendingPacketIndexes = packetCount > 1
      ? Array.from({ length: packetCount - 1 }, (_value, pendingIndex) => pendingIndex + 2)
      : [];
    return {
      rawSourceIndex: index + 1,
      sourceName: raw?.sourceName || "",
      sourceUrl: raw?.sourceUrl || "",
      sourceTextPath: raw?.sourceTextPath || null,
      charCount: Number(raw?.charCount || 0),
      packetSizeChars,
      packetCount,
      deliveredPacketIndexes,
      pendingPacketIndexes,
      nextRequiredPacketIndex: pendingPacketIndexes[0] || null,
      mustReadAllPacketsBeforeFinal: packetCount > 1,
    };
  });
  const pendingPackets = sources.flatMap((source) =>
    source.pendingPacketIndexes.map((packetIndex) => ({
      sourceName: source.sourceName,
      sourceUrl: source.sourceUrl,
      sourceTextPath: source.sourceTextPath,
      packetIndex,
      packetSizeChars: source.packetSizeChars,
    }))
  );
  return {
    status: pendingPackets.length ? "PENDING_PACKET_READS" : "ALL_PACKETS_RETURNED",
    instruction: pendingPackets.length
      ? "Before final JSON, call footbmac_source_text_packet_reader for every pendingPackets item."
      : "No extra raw text packet calls are required.",
    sources,
    pendingPackets,
  };
}

function slimFootbMacPageRead(page: any) {
  return {
    status: page?.status,
    accepted: page?.accepted === true,
    sourceName: page?.sourceName || page?.source || "",
    sourceUrl: page?.sourceUrl || page?.url || page?.requestedUrl || "",
    pageType: page?.pageType || "",
    fetchMethod: page?.fetchMethod || "",
    httpStatus: page?.httpStatus || "",
    title: page?.title || "",
    validation: page?.validation || {},
    warnings: Array.isArray(page?.warnings) ? page.warnings : [],
    rejectionReasons: Array.isArray(page?.rejectionReasons) ? page.rejectionReasons : [],
    quoteCandidateCount: Array.isArray(page?.quoteCandidates) ? page.quoteCandidates.length : Number(page?.quoteCandidateCount || 0),
    textCharCount: Number(page?.textCharCount || 0),
  };
}

function recordFingerprint(value: any) {
  return normalizedText(JSON.stringify(value || {})).slice(0, 180);
}

async function writeFootbMacRawSourceTextFiles(records: Record<string, any[]>, outputFolder: string) {
  const rawRows = records.RawSourceText || [];
  if (!rawRows.length) return [];
  const rawFolder = join(outputFolder, "raw_source_text");
  await mkdir(rawFolder, { recursive: true });
  const written: any[] = [];
  for (let index = 0; index < rawRows.length; index += 1) {
    const raw = rawRows[index] || {};
    const sourceName = safeFolderPart(raw.sourceName || `source_${index + 1}`, `source_${index + 1}`);
    const text = String(raw.text || "");
    const usableText = String(raw.usableText || "");
    const fileText = text || usableText;
    if (!fileText) continue;
    const ordinal = String(index + 1).padStart(3, "0");
    const sourceTextPath = join(rawFolder, `${ordinal}_${sourceName}.txt`);
    await writeFile(sourceTextPath, fileText, "utf8");
    raw.sourceTextPath = sourceTextPath;
    raw.textHash = hashText(fileText);
    raw.charCount = fileText.length;
    raw.textPacketCharSize = FOOTBMAC_TEXT_PACKET_CHARS;
    raw.textPacketCount = Math.max(1, Math.ceil(fileText.length / FOOTBMAC_TEXT_PACKET_CHARS));
    raw.textPacket = fileText.slice(0, FOOTBMAC_TEXT_PACKET_CHARS);
    raw.packetIndex = 1;
    raw.deliveredPacketIndexes = [1];
    raw.hasNextPacket = raw.textPacketCount > 1;
    raw.nextPacketIndex = raw.textPacketCount > 1 ? 2 : null;
    raw.allPacketsDelivered = raw.textPacketCount <= 1;
    raw.pendingPacketIndexes = raw.textPacketCount > 1
      ? Array.from({ length: raw.textPacketCount - 1 }, (_value, pendingIndex) => pendingIndex + 2)
      : [];
    raw.mustReadAllPacketsBeforeFinal = raw.textPacketCount > 1;

    if (usableText && usableText !== text) {
      const usableTextPath = join(rawFolder, `${ordinal}_${sourceName}_usable.txt`);
      await writeFile(usableTextPath, usableText, "utf8");
      raw.usableTextPath = usableTextPath;
      raw.usableTextHash = hashText(usableText);
      raw.usableTextCharCount = usableText.length;
      raw.usableTextPacketCount = Math.max(1, Math.ceil(usableText.length / FOOTBMAC_TEXT_PACKET_CHARS));
    }

    written.push({
      sourceName: raw.sourceName || "",
      sourceUrl: raw.sourceUrl || "",
      sourceTextPath: raw.sourceTextPath,
      usableTextPath: raw.usableTextPath || null,
      charCount: raw.charCount,
      textHash: raw.textHash,
      textPacketCharSize: raw.textPacketCharSize,
      textPacketCount: raw.textPacketCount,
    });
  }
  return written;
}

function pushUniqueRecord(target: any[], record: any, limit: number) {
  if (!record || target.length >= limit) return;
  const key = recordFingerprint({
    type: record.recordType || record.eventType || record.analysisType || record.teamName || record.sourceUrl,
    quoteText: record.quoteText,
    sourceUrl: record.sourceUrl,
  });
  if (target.some((existing) => recordFingerprint({
    type: existing.recordType || existing.eventType || existing.analysisType || existing.teamName || existing.sourceUrl,
    quoteText: existing.quoteText,
    sourceUrl: existing.sourceUrl,
  }) === key)) return;
  target.push(record);
}

function formationInfo(text: string) {
  const match = cleanFootbMacText(text).match(/\b([1-5](?:-[1-5]){2,4})\b/);
  if (!match) return null;
  const parts = match[1].split("-").map((part) => Number(part)).filter((part) => Number.isFinite(part));
  if (parts.length < 3) return null;
  return {
    formation: match[1],
    defenders: parts[0],
    midfielders: parts.slice(1, -1).reduce((sum, part) => sum + part, 0),
    forwards: parts[parts.length - 1],
  };
}

function titleTeamOrder(title: string, fixture: ReturnType<typeof parseFixtureFromArgs>) {
  const cleanTitle = cleanFootbMacText(title);
  const ordered = [fixture.homeTeam, fixture.awayTeam].filter(Boolean);
  const first = ordered.find((team) => normalizedText(cleanTitle).startsWith(normalizedText(team)));
  if (!first) return { firstTeam: null, secondTeam: null };
  const second = ordered.find((team) => team !== first) || null;
  return { firstTeam: first, secondTeam: second };
}

function teamHeadingFromText(text: string, fixture: ReturnType<typeof parseFixtureFromArgs>) {
  const lower = normalizedText(text);
  for (const team of [fixture.homeTeam, fixture.awayTeam].filter(Boolean)) {
    const teamKey = normalizedText(team);
    if (lower.includes(`${teamKey} lineup`) || lower.includes(`${teamKey} lineups`) || lower.includes(`${teamKey} formation`)) return team;
    if (lower.startsWith(`as for ${teamKey}`)) return team;
  }
  return null;
}

function teamForExtractedSegment(text: string, fixture: ReturnType<typeof parseFixtureFromArgs>, currentTeam: string | null, titleFirstTeam: string | null) {
  return teamFromText(text, fixture) || teamHeadingFromText(text, fixture) || (normalizedText(text).includes("new world champions") ? titleFirstTeam : null) || currentTeam || null;
}

function matchScoreFromText(text: string) {
  const clean = cleanFootbMacText(text);
  const bracket = clean.match(/\[([^\]]*?\d+\s*[-:]\s*\d+[^\]]*?)\]/);
  if (bracket) return bracket[1].replace(/\s+/g, " ").trim();
  const direct = clean.match(/\b(\d+\s*[-:]\s*\d+(?:\s*AET|\s*after extra time)?)\b/i);
  return direct ? direct[1].replace(/\s+/g, " ").trim() : null;
}

function eventSummaryFromQuote(quote: string) {
  return cleanFootbMacText(quote).replace(/\s+/g, " ").trim();
}

function fullQuoteText(segment: string) {
  return cleanFootbMacText(segment).replace(/\s+/g, " ").trim();
}

function extractFootbMacStructuredRecords(pages: any[], fixture: ReturnType<typeof parseFixtureFromArgs>) {
  const records = emptyFootbMacStructuredRecords();
  let eventIndex = 1;
  let analysisIndex = 1;
  let fragmentIndex = 1;

  for (const page of pages || []) {
    const sourceName = page.sourceName || page.source || "Source Page";
    const sourceUrl = page.sourceUrl || page.url || page.requestedUrl || "";
    const title = cleanFootbMacText(page.title || "");
    const pageText = cleanFootbMacText(page.readableText || page.readableTextPacket || "");
    const extractionText = mainArticleText(pageText);
    const accepted = page.accepted === true || page.status === "ACCEPTED";
    const pageDate = page.validation?.pageDate || null;
    const score = matchScoreFromText(title) || matchScoreFromText(extractionText.slice(0, 1000));
    const titleOrder = titleTeamOrder(title, fixture);

    records.SourceAudit.push({
      recordType: "SourceAudit",
      sourceName,
      sourceUrl,
      pageType: page.pageType || "",
      status: page.status || (accepted ? "ACCEPTED" : "UNKNOWN"),
      accepted,
      fetchMethod: page.fetchMethod || "",
      warnings: Array.isArray(page.warnings) ? page.warnings : [],
      rejectionReasons: Array.isArray(page.rejectionReasons) ? page.rejectionReasons : [],
      message: accepted ? "Accepted source page and extracted MVP structured records." : "Source page was not accepted for structured extraction.",
    });

    if (!accepted) continue;

    records.MatchMetadata.push({
      recordType: "MatchMetadata",
      fixture: fixture.Fixture,
      homeTeam: fixture.homeTeam,
      awayTeam: fixture.awayTeam,
      competition: fixture.Competition,
      year: fixture.Year,
      matchDate: pageDate,
      score,
      sourceName,
      sourceUrl,
      quoteText: title || shortenQuote(pageText.slice(0, 280)),
      confidence: 0.82,
    });

    records.RawSourceText.push({
      recordType: "RawSourceText",
      sourceName,
      sourceUrl,
      extractionMethod: page.fetchMethod || "api_fetch",
      charCount: pageText.length,
      usableTextCharCount: extractionText.length,
      text: pageText,
      usableText: extractionText,
      textPacket: pageText.slice(0, 5000),
    });

    const segments = textToSegments(extractionText);
    let currentTeam: string | null = null;

    for (const segment of segments) {
      const quoteText = fullQuoteText(segment);
      const lower = normalizedText(segment);
      const headingTeam = teamHeadingFromText(segment, fixture);
      if (headingTeam) currentTeam = headingTeam;
      if (lower.startsWith("topics") || lower.startsWith("read more") || lower.includes("this post is for paying subscribers only")) continue;

      const visualMatch = cleanFootbMacText(segment).match(/^Figure\s+\d+\b/i);
      if (visualMatch) {
        pushUniqueRecord(records.VisualEvidence, {
          recordType: "VisualEvidence",
          evidenceType: "figure_caption",
          caption: quoteText,
          phase: phaseFromText(segment, null, "full_match"),
          sourceName,
          sourceUrl,
          quoteText,
        }, 200);
        continue;
      }

      const formation = formationInfo(segment);
      const teamSheetFormation = lower.includes("lineup") || lower.includes("lineups") || lower.includes("set up") || lower.includes("base ") || lower.startsWith("as for ");
      if (formation && teamSheetFormation) {
        const teamName = teamForExtractedSegment(segment, fixture, currentTeam, titleOrder.firstTeam);
        pushUniqueRecord(records.TeamSheets, {
          recordType: "TeamSheet",
          teamName,
          side: teamName && teamName === fixture.homeTeam ? "home" : teamName && teamName === fixture.awayTeam ? "away" : null,
          formation: formation.formation,
          defenders: formation.defenders,
          midfielders: formation.midfielders,
          forwards: formation.forwards,
          baseShape: formation.formation,
          sourceName,
          sourceUrl,
          quoteText,
          confidence: teamName ? 0.78 : 0.55,
        }, 100);
      }

      if (isLikelyMatchEventSegment(segment)) {
        const minute = extractMinute(segment);
        const timeAnchor = timeAnchorFromText(segment);
        const phase = phaseFromText(segment, minute, "full_match");
        const eventType = eventTypeFromText(segment);
        if (eventType === "substitution" && !minute && !timeAnchor && lower.includes("made six substitutions during the match")) continue;
        if (eventType === "substitution" && !minute && !timeAnchor && lower.includes("who replaced")) continue;
        const eventKey = `event-${String(eventIndex).padStart(3, "0")}`;
        eventIndex += 1;
        pushUniqueRecord(records.MatchEvents, {
          recordType: "MatchEvent",
          eventKey,
          eventType,
          minute,
          timeAnchor,
          phase,
          team: teamForExtractedSegment(segment, fixture, currentTeam, titleOrder.firstTeam),
          player: null,
          eventSummary: eventSummaryFromQuote(quoteText),
          sourceName,
          sourceUrl,
          quoteText,
          confidence: minute || timeAnchor ? 0.74 : 0.52,
        }, 500);
      }

      if (!isLowValueAnalysisHeading(segment)) {
        const analysisType = analysisTypeFromText(segment);
        const timeAnchor = timeAnchorFromText(segment);
        const phase = phaseFromText(segment, extractMinute(segment), analysisType === "formation_structure" ? "pre_match" : "full_match");
        pushUniqueRecord(records.AnalysisBlocks, {
          recordType: "AnalysisBlock",
          analysisKey: `analysis-${String(analysisIndex).padStart(3, "0")}`,
          analysisType,
          phase,
          timeAnchor,
          eventLink: null,
          team: teamForExtractedSegment(segment, fixture, currentTeam, titleOrder.firstTeam),
          claim: eventSummaryFromQuote(quoteText),
          evidenceSummary: eventSummaryFromQuote(quoteText),
          sourceName,
          sourceUrl,
          quoteText,
          confidence: 0.68,
        }, 300);
        analysisIndex += 1;
      }

      if (records.RawSourceText.length && fragmentIndex <= 2000) {
        records.RawSourceText[records.RawSourceText.length - 1].fragmentCount = fragmentIndex;
        fragmentIndex += 1;
      }
    }
  }

  return records;
}

async function fetchPage(url: string, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "user-agent": "Mozilla/5.0 CashGrabSourceReader/1.0",
        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,application/json;q=0.7,*/*;q=0.5",
      },
    } as any);
    const text = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      finalUrl: response.url || url,
      contentType: response.headers.get("content-type") || "",
      text,
    };
  } finally {
    clearTimeout(timer);
  }
}

function commonBrowserPaths() {
  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const localAppData = process.env.LOCALAPPDATA || "";
  return [
    process.env.CHROME_PATH,
    process.env.CHROME_EXE,
    process.env.BROWSER_RENDERER_PATH,
    join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
    join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
    localAppData ? join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : "",
    join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
    localAppData ? join(localAppData, "Microsoft", "Edge", "Application", "msedge.exe") : "",
    "chrome",
    "chrome.exe",
    "msedge",
    "msedge.exe",
  ].filter(Boolean).map(String);
}

function commonTesseractPaths(args: any) {
  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  return [
    args?.tesseractPath,
    args?.tesseract_path,
    process.env.TESSERACT_PATH,
    process.env.TESSERACT_EXE,
    join(programFiles, "Tesseract-OCR", "tesseract.exe"),
    join(programFilesX86, "Tesseract-OCR", "tesseract.exe"),
    "tesseract",
    "tesseract.exe",
  ].filter(Boolean).map(String);
}

function executableExistsOrCommand(value: string) {
  if (!value) return false;
  if (/^[a-z0-9_.-]+$/i.test(value)) return true;
  return existsSync(value);
}

function detectBrowserExecutable(args: any) {
  const preferred = firstString(args?.chromeExecutablePath, args?.chrome_executable_path, args?.browserExecutablePath, args?.browser_executable_path);
  const candidates = preferred ? [preferred, ...commonBrowserPaths()] : commonBrowserPaths();
  return candidates.find(executableExistsOrCommand) || "";
}

function detectTesseractExecutable(args: any) {
  return commonTesseractPaths(args || {}).find(executableExistsOrCommand) || "";
}

async function runBrowserCommand(args: any, commandArgs: string[], timeoutMs: number, maxBuffer = 1024 * 1024 * 30) {
  const executable = detectBrowserExecutable(args || {});
  if (!executable) throw new Error("Chrome/Edge executable not found.");
  const userDataDir = await mkdtemp(join(tmpdir(), "cashgrab-browser-"));
  try {
    const fullArgs = [
      "--headless=new",
      "--disable-gpu",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-dev-shm-usage",
      "--disable-popup-blocking",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-search-engine-choice-screen",
      "--window-size=1440,2400",
      "--virtual-time-budget=8000",
      `--user-data-dir=${userDataDir}`,
      ...commandArgs,
    ];
    const result = await execFileAsync(executable, fullArgs, {
      timeout: timeoutMs,
      maxBuffer,
      env: process.env,
    });
    return { ...result, executable };
  } finally {
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function fetchPageWithChrome(url: string, args: any, timeoutMs: number) {
  const { stdout, stderr, executable } = await runBrowserCommand(args, ["--dump-dom", url], timeoutMs);
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    finalUrl: url,
    contentType: "text/html; rendered=chrome",
    text: stdout,
    browserExecutable: executable,
    stderr: stderr ? String(stderr).slice(0, 2000) : "",
  };
}

async function screenshotPageWithChrome(url: string, args: any, timeoutMs: number) {
  const screenshotDir = await mkdtemp(join(tmpdir(), "cashgrab-ocr-"));
  const screenshotPath = join(screenshotDir, "page.png");
  try {
    const { stderr, executable } = await runBrowserCommand(args, [`--screenshot=${screenshotPath}`, url], timeoutMs, 1024 * 1024 * 10);
    return {
      screenshotPath,
      executable,
      stderr: stderr ? String(stderr).slice(0, 2000) : "",
      cleanup: async () => rm(screenshotDir, { recursive: true, force: true }).catch(() => undefined),
    };
  } catch (error) {
    await rm(screenshotDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function ocrScreenshot(url: string, args: any, timeoutMs: number) {
  const tesseract = detectTesseractExecutable(args || {});
  if (!tesseract) {
    return {
      ok: false,
      status: "OCR_UNAVAILABLE",
      text: "",
      warning: "tesseract_not_found",
    };
  }
  const screenshot = await screenshotPageWithChrome(url, args, timeoutMs);
  try {
    const { stdout, stderr } = await execFileAsync(tesseract, [screenshot.screenshotPath, "stdout", "-l", "eng"], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024 * 20,
      env: process.env,
    });
    return {
      ok: true,
      status: "OCR_COMPLETED",
      text: stdout,
      screenshotPath: screenshot.screenshotPath,
      browserExecutable: screenshot.executable,
      tesseractExecutable: tesseract,
      stderr: [screenshot.stderr, stderr ? String(stderr).slice(0, 2000) : ""].filter(Boolean).join("\n"),
    };
  } finally {
    await screenshot.cleanup();
  }
}

function analyzeFetchedSourcePage(options: any) {
  const { args, url, fetched, fetchMethod, fallbackAttempts = [], extraWarnings = [] } = options;
  const fixture = parseFixtureFromArgs(args || {});
  const sourceName = firstString(args?.sourceName, args?.source, args?.pageName) || "Source Page";
  const sourceId = firstString(args?.sourceId, args?.source_id, args?.plannedSource?.sourceId);
  const sourcePageProfileId = firstString(args?.sourcePageProfileId, args?.source_page_profile_id, args?.plannedSource?.sourcePageProfileId);
  const profileName = firstString(args?.profileName, args?.profile_name, args?.plannedSource?.profileName);
  const searchQuery = firstString(args?.searchQuery, args?.search_query);
  const discoveryMethod = firstString(args?.discoveryMethod, args?.discovery_method);
  const expectedPageType = firstString(args?.pageType, args?.expectedPageType);
  const maxQuoteCandidates = Math.max(1, Math.min(80, Number(args?.maxQuoteCandidates || args?.max_quote_candidates || 20)));
  const maxTextChars = Math.max(1000, Math.min(60000, Number(args?.maxTextChars || args?.max_text_chars || 12000)));
  const includeFullText = args?.includeFullText === true || args?.include_full_text === true;
  const validationMode = firstString(args?.validationMode, args?.validation_mode) === "strict" ? "strict" : "balanced";

  const raw = fetched.text || "";
  const looksHtml = /<html|<body|<article|<main|<div|<p/i.test(raw);
  const title = looksHtml ? extractHtmlTitle(raw) : "";
  const readableText = looksHtml ? htmlToReadableText(raw) : decodeHtmlEntities(raw).replace(/\r\n/g, "\n").trim();
  const searchable = [url, fetched.finalUrl, title, readableText.slice(0, 50000)].join("\n");
  const pageType = classifyPageType(expectedPageType, fetched.finalUrl || url, title, readableText);
  const pageDate = extractPageDate(raw, readableText);
  const now = new Date();
  const olderThanFourWeeks = pageDate ? (now.getTime() - new Date(pageDate).getTime()) > 28 * 24 * 60 * 60 * 1000 : false;
  const teamHits = {
    homeTeam: fixture.homeTeam ? termHit(searchable, fixture.homeTeam) : false,
    awayTeam: fixture.awayTeam ? termHit(searchable, fixture.awayTeam) : false,
  };
  const validation = {
    fixture: fixture.Fixture,
    competition: fixture.Competition,
    year: fixture.Year,
    teamHits,
    competitionHit: fixture.Competition ? termHit(searchable, fixture.Competition) : false,
    yearHit: fixture.Year ? termHit(searchable, fixture.Year) : false,
    pageDate,
    olderThanFourWeeks,
  };
  const rejectionReasons: string[] = [];
  const warnings: string[] = [];
  if (!fetched.ok) rejectionReasons.push(`http_${fetched.status}`);
  if (fixture.homeTeam && fixture.awayTeam && (!teamHits.homeTeam || !teamHits.awayTeam)) rejectionReasons.push("missing_one_or_both_teams");
  if (!readableText || readableText.length < 200) warnings.push("low_readable_text");
  if (/\bthis post is for paying subscribers only\b/i.test(readableText) || /\bplease subscribe to continue reading\b/i.test(readableText)) {
    warnings.push("paywall_or_member_gate_detected");
  }
  extraWarnings.forEach((warning: string) => warnings.push(warning));

  const quoteCandidates = quoteCandidatesFromText(readableText, fixture, sourceName, fetched.finalUrl || url, maxQuoteCandidates);
  const accepted = rejectionReasons.length === 0;
  const result: any = {
    status: accepted ? "ACCEPTED" : "REJECTED",
    accepted,
    sourceName,
    sourceId,
    sourcePageProfileId,
    profileName,
    sourceUrl: fetched.finalUrl || url,
    requestedUrl: url,
    searchQuery,
    discoveryMethod,
    pageType,
    fetchMethod,
    fallbackAttempts,
    httpStatus: fetched.status,
    contentType: fetched.contentType,
    title,
    fixture,
    validation,
    warnings,
    rejectionReasons,
    quoteCandidateCount: quoteCandidates.length,
    quoteCandidates,
    readableTextPacket: readableText.slice(0, maxTextChars),
    textCharCount: readableText.length,
  };
  if (includeFullText) {
    result.readableText = readableText;
    result.usableText = mainArticleText(readableText);
  }
  return result;
}

function failedSourcePageRead(args: any, url: string, fetchMethod: string, error: any, fallbackAttempts: any[] = []) {
  const fixture = parseFixtureFromArgs(args || {});
  return {
    status: "FETCH_FAILED",
    accepted: false,
    sourceName: firstString(args?.sourceName, args?.source, args?.pageName) || "Source Page",
    sourceUrl: url,
    requestedUrl: url,
    pageType: firstString(args?.pageType, args?.expectedPageType) || "unknown",
    fetchMethod,
    fallbackAttempts,
    error: error?.message || String(error),
    rejectionReasons: [`${fetchMethod}_failed`],
    warnings: [],
    fixture,
    quoteCandidateCount: 0,
    quoteCandidates: [],
    textCharCount: 0,
  };
}

function sourceReadScore(result: any) {
  if (!result || typeof result !== "object") return -100000;
  const quoteCount = Number(result.quoteCandidateCount || 0);
  const textChars = Number(result.textCharCount || 0);
  const rejectionCount = Array.isArray(result.rejectionReasons) ? result.rejectionReasons.length : 0;
  const warningCount = Array.isArray(result.warnings) ? result.warnings.length : 0;
  return (result.accepted ? 1000 : 0) + quoteCount * 40 + Math.min(300, textChars / 50) - rejectionCount * 120 - warningCount * 8;
}

function shouldTrySourceFallback(result: any) {
  if (!result) return true;
  if (!result.accepted) return true;
  if (Number(result.quoteCandidateCount || 0) === 0) return true;
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  return warnings.includes("low_readable_text") && Number(result.quoteCandidateCount || 0) === 0;
}

function fetchStrategy(args: any) {
  const value = firstString(args?.fetchStrategy, args?.fetch_strategy, args?.strategy);
  if (["api_only", "api_then_chrome", "api_then_chrome_then_ocr"].includes(value)) return value;
  return "api_then_chrome_then_ocr";
}

function withAttempt(attempts: any[], attempt: any) {
  return [...attempts, { ...attempt, at: new Date().toISOString() }];
}

async function runFootbMacSourcePageReader(args: any) {
  const url = firstString(args?.url, args?.sourceUrl);
  if (!url) throw new Error("footbmac_source_page_reader needs url.");
  const timeoutMs = Math.max(5000, Math.min(60000, Number(args?.timeoutMs || args?.timeout_ms || 20000)));
  const strategy = fetchStrategy(args || {});
  let attempts: any[] = [];
  let best: any = null;

  try {
    const fetched = await fetchPage(url, timeoutMs);
    attempts = withAttempt(attempts, { method: "api_fetch", status: fetched.ok ? "completed" : "http_error", httpStatus: fetched.status });
    best = analyzeFetchedSourcePage({ args, url, fetched, fetchMethod: "api_fetch", fallbackAttempts: attempts });
  } catch (error: any) {
    attempts = withAttempt(attempts, { method: "api_fetch", status: "failed", error: error?.message || String(error) });
    best = failedSourcePageRead(args, url, "api_fetch", error, attempts);
  }

  if (strategy !== "api_only" && shouldTrySourceFallback(best)) {
    try {
      const fetched = await fetchPageWithChrome(url, args || {}, timeoutMs);
      attempts = withAttempt(attempts, { method: "chrome_rendered_dom", status: "completed", executable: fetched.browserExecutable });
      const rendered = analyzeFetchedSourcePage({ args, url, fetched, fetchMethod: "chrome_rendered_dom", fallbackAttempts: attempts });
      if (sourceReadScore(rendered) >= sourceReadScore(best)) best = rendered;
    } catch (error: any) {
      attempts = withAttempt(attempts, { method: "chrome_rendered_dom", status: "failed", error: error?.message || String(error) });
      if (best) best.fallbackAttempts = attempts;
    }
  }

  if (strategy === "api_then_chrome_then_ocr" && shouldTrySourceFallback(best)) {
    try {
      const ocr = await ocrScreenshot(url, args || {}, timeoutMs);
      if (ocr.ok) {
        attempts = withAttempt(attempts, {
          method: "chrome_screenshot_ocr",
          status: ocr.status,
          browserExecutable: ocr.browserExecutable,
          tesseractExecutable: ocr.tesseractExecutable,
        });
        const fetched = {
          ok: true,
          status: 200,
          statusText: "OK",
          finalUrl: url,
          contentType: "text/plain; source=chrome_screenshot_ocr",
          text: ocr.text,
        };
        const ocrResult = analyzeFetchedSourcePage({
          args,
          url,
          fetched,
          fetchMethod: "chrome_screenshot_ocr",
          fallbackAttempts: attempts,
        });
        if (sourceReadScore(ocrResult) >= sourceReadScore(best)) best = ocrResult;
      } else {
        attempts = withAttempt(attempts, { method: "chrome_screenshot_ocr", status: ocr.status, warning: ocr.warning });
        if (best) {
          best.fallbackAttempts = attempts;
          best.warnings = uniqueArray([...(Array.isArray(best.warnings) ? best.warnings : []), ocr.warning].filter(Boolean));
        }
      }
    } catch (error: any) {
      attempts = withAttempt(attempts, { method: "chrome_screenshot_ocr", status: "failed", error: error?.message || String(error) });
      if (best) best.fallbackAttempts = attempts;
    }
  }

  if (best) best.fallbackAttempts = attempts;
  return best;
}

function normalizePageResult(page: any) {
  if (!page || typeof page !== "object") return {};
  if (page.data && typeof page.data === "object") return page.data;
  return page;
}

function runFootbMacSourcePacketWriter(args: any) {
  const fixture = parseFixtureFromArgs(args || {});
  const pages = (Array.isArray(args?.pages) ? args.pages : [])
    .map(normalizePageResult)
    .filter((page: any) => page && typeof page === "object");
  const maxPackets = Math.max(1, Math.min(100, Number(args?.maxPackets || args?.max_packets || 20)));
  const maxQuotesPerPage = Math.max(1, Math.min(30, Number(args?.maxQuotesPerPage || args?.max_quotes_per_page || 8)));
  const auditRows = pages.map((page: any) => ({
    sourceName: page.sourceName || page.source || "",
    pageType: page.pageType || "",
    sourceUrl: page.sourceUrl || page.url || "",
    status: page.status || (page.accepted ? "ACCEPTED" : "UNKNOWN"),
    accepted: page.accepted === true,
    fetchMethod: page.fetchMethod || "",
    fallbackAttempts: Array.isArray(page.fallbackAttempts) ? page.fallbackAttempts.map((attempt: any) => `${attempt.method}:${attempt.status}`).join(" > ") : "",
    httpStatus: page.httpStatus || "",
    quoteCandidateCount: Array.isArray(page.quoteCandidates) ? page.quoteCandidates.length : 0,
    rejectionReasons: Array.isArray(page.rejectionReasons) ? page.rejectionReasons.join("; ") : "",
    warnings: Array.isArray(page.warnings) ? page.warnings.join("; ") : "",
  }));
  const sourcePackets = pages
    .filter((page: any) => page.accepted === true || page.status === "ACCEPTED")
    .slice(0, maxPackets)
    .map((page: any) => ({
      sourceName: page.sourceName || page.source || "",
      sourceUrl: page.sourceUrl || page.url || "",
      pageType: page.pageType || "",
      title: page.title || "",
      validation: page.validation || {},
      quoteCandidates: (Array.isArray(page.quoteCandidates) ? page.quoteCandidates : []).slice(0, maxQuotesPerPage),
    }));
  const structuredRecords = extractFootbMacStructuredRecords(pages, fixture);
  const counts = structuredRecordCounts(structuredRecords);
  const recordPackets = structuredRecordPackets(structuredRecords);
  return {
    status: sourcePackets.length ? "SOURCE_PACKETS_READY" : "NO_ACCEPTED_SOURCE_PACKETS",
    outputMode: "source_packets_with_structured_records",
    fixture,
    sourcePackets,
    structuredRecords,
    structuredRecordPackets: recordPackets,
    auditRows,
    acceptedPageCount: sourcePackets.length,
    totalPageCount: pages.length,
    totalQuoteCandidates: sourcePackets.reduce((sum: number, page: any) => sum + (Array.isArray(page.quoteCandidates) ? page.quoteCandidates.length : 0), 0),
    structuredRecordCounts: counts,
    dataQualityWarnings: [
      "MVP deterministic extractor is active; review confidence values before using records as final editorial truth.",
      "Full readable source text and structured records are prepared for FootbMacLab SQL persistence.",
    ],
  };
}

function hashText(value: any) {
  return createHash("sha256").update(String(value ?? "")).digest("hex");
}

function safeSqlId(value: any, fallback = "item") {
  const cleaned = normalizedText(value)
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]+/g, "")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || fallback;
}

function footbmacFixtureKey(fixture: ReturnType<typeof parseFixtureFromArgs>) {
  return safeSqlId([fixture.homeTeam, fixture.awayTeam, fixture.Competition, fixture.Year].filter(Boolean).join("__"), "fixture");
}

function dateOrNull(value: any) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date;
}

function sqlPageTypeId(value: any) {
  const normalized = safeSqlId(value, "unknown");
  const aliases: Record<string, string> = {
    live_commentary: "live_blog",
    stats_match_centre: "match_centre",
    lineups_formations: "lineups_page",
    tactical: "tactical_analysis",
    analysis: "tactical_analysis",
  };
  const id = aliases[normalized] || normalized;
  const valid = new Set([
    "match_centre",
    "live_blog",
    "play_by_play",
    "match_report",
    "tactical_analysis",
    "stats_page",
    "lineups_page",
    "reddit_thread",
    "prediction",
    "tag_page",
    "wrong_fixture",
    "unknown",
  ]);
  return valid.has(id) ? id : "unknown";
}

function sqlExtractionMethodId(value: any) {
  const normalized = safeSqlId(value, "api_fetch");
  if (normalized.includes("ocr")) return "screenshot_ocr";
  if (normalized.includes("chrome")) return "chrome_rendered_dom";
  if (normalized === "manual_import" || normalized === "cached_artifact") return normalized;
  return "api_fetch";
}

function sqlAccessStatusId(page: any) {
  const warnings = Array.isArray(page?.warnings) ? page.warnings.join(" ").toLowerCase() : "";
  const rejections = Array.isArray(page?.rejectionReasons) ? page.rejectionReasons.join(" ").toLowerCase() : "";
  const method = String(page?.fetchMethod || "").toLowerCase();
  if (warnings.includes("paywall")) return "paywall";
  if (rejections.includes("date")) return "date_out_of_range";
  if (rejections.includes("missing_one_or_both_teams") || rejections.includes("wrong_fixture")) return "wrong_fixture";
  if (rejections.includes("http_") || rejections.includes("api_fetch_failed")) return "api_failed";
  if (rejections.length) return "parse_failed";
  if (method.includes("ocr")) return "ocr_read";
  if (method.includes("chrome")) return "chrome_read";
  return "read";
}

function sqlIssueTypeId(page: any) {
  const warnings = Array.isArray(page?.warnings) ? page.warnings.join(" ").toLowerCase() : "";
  const rejections = Array.isArray(page?.rejectionReasons) ? page.rejectionReasons.join(" ").toLowerCase() : "";
  if (warnings.includes("paywall")) return "paywall";
  if (warnings.includes("low_readable_text")) return "access_limited";
  if (rejections.includes("date")) return "date_out_of_range";
  if (rejections.includes("missing_one_or_both_teams") || rejections.includes("wrong_fixture")) return "wrong_fixture";
  if (rejections.includes("no_exact")) return "no_exact_page";
  if (rejections.includes("http_") || rejections.includes("failed")) return "access_limited";
  if (rejections.length) return "parse_failed";
  return null;
}

function sqlPhaseId(value: any, fallback = "full_match") {
  const normalized = safeSqlId(value, fallback);
  const aliases: Record<string, string> = {
    fulltime: "post_match",
    extra_time: "extra_time_1",
  };
  const id = aliases[normalized] || normalized;
  const valid = new Set([
    "pre_match",
    "opening",
    "first_half",
    "halftime",
    "second_half",
    "closing",
    "extra_time_1",
    "extra_time_halftime",
    "extra_time_2",
    "penalty_shootout",
    "full_match",
    "post_match",
  ]);
  return valid.has(id) ? id : fallback;
}

function sqlAnalysisTypeId(value: any) {
  const normalized = safeSqlId(value, "tactical_takeaway");
  const aliases: Record<string, string> = {
    press_block_defend: "pressing_defensive_shape",
    pressing: "pressing_defensive_shape",
    defensive_shape: "pressing_defensive_shape",
    formation: "formation_structure",
    other: "tactical_takeaway",
  };
  const id = aliases[normalized] || normalized;
  const valid = new Set([
    "context_stats",
    "formation_structure",
    "buildup",
    "pressing_defensive_shape",
    "transition",
    "chance_creation",
    "set_piece",
    "substitution_adjustment",
    "tactical_takeaway",
  ]);
  return valid.has(id) ? id : "tactical_takeaway";
}

function sqlEventTypeId(value: any) {
  const normalized = safeSqlId(value, "other");
  const valid = new Set([
    "kickoff",
    "shot",
    "goal",
    "chance",
    "save",
    "foul",
    "yellow_card",
    "red_card",
    "offside",
    "substitution",
    "corner",
    "free_kick",
    "penalty",
    "var",
    "halftime",
    "fulltime",
    "extra_time_start",
    "extra_time_halftime",
    "penalty_shootout_start",
    "penalty_scored",
    "penalty_missed",
    "penalty_saved",
    "other",
  ]);
  return valid.has(normalized) ? normalized : "other";
}

function recordTypeForSegment(segment: string) {
  const lower = normalizedText(segment);
  if (cleanFootbMacText(segment).match(/^Figure\s+\d+\b/i)) return "visual_evidence";
  if (formationInfo(segment) && (lower.includes("lineup") || lower.includes("lineups") || lower.includes("set up") || lower.includes("base ") || lower.startsWith("as for "))) return "team_sheet";
  if (isLikelyMatchEventSegment(segment)) return "match_event";
  if (lower.includes("xg") || lower.includes("possession") || lower.includes("shots")) return "stats_block";
  if (!isLowValueAnalysisHeading(segment)) return "analysis_block";
  return null;
}

function recordsForSourceUrl(records: any[], sourceUrl: string) {
  const normalizedUrl = String(sourceUrl || "").replace(/\/$/, "");
  return (records || []).filter((record) => String(record?.sourceUrl || "").replace(/\/$/, "") === normalizedUrl);
}

function findFragmentIdForQuote(fragments: any[], quote: any) {
  const q = normalizedText(quote);
  if (!q) return null;
  const exact = fragments.find((fragment) => normalizedText(fragment.fragmentText) === q);
  if (exact) return exact.id;
  const near = fragments.find((fragment) => {
    const text = normalizedText(fragment.fragmentText);
    return text && (text.startsWith(q) || q.startsWith(text));
  });
  return near?.id || null;
}

async function resolveFootbMacSourceId(tx: any, page: any) {
  const explicitId = safeSqlId(firstString(page?.sourceId, page?.source_id), "");
  if (explicitId) {
    const existing = await tx.footbMacSource.findUnique({ where: { id: explicitId } });
    if (existing) return existing.id;
  }
  const sourceName = firstString(page?.sourceName, page?.source, page?.profileName) || "Source Page";
  const existingByName = await tx.footbMacSource.findFirst({ where: { name: sourceName } });
  if (existingByName) return existingByName.id;
  const host = urlHost(page?.sourceUrl || page?.url || "");
  const sources = await tx.footbMacSource.findMany({ select: { id: true, baseUrl: true } });
  const existingByHost = sources.find((source: any) => {
    const sourceHost = urlHost(source.baseUrl || "");
    return sourceHost && host && (host === sourceHost || host.endsWith("." + sourceHost));
  });
  if (existingByHost) return existingByHost.id;
  const generatedId = safeSqlId(explicitId || host || sourceName, "source");
  const origin = host ? `https://${host}` : firstString(page?.sourceUrl, page?.url) || "";
  const source = await tx.footbMacSource.upsert({
    where: { id: generatedId },
    update: {
      name: sourceName,
      baseUrl: origin,
      updatedAt: new Date(),
    },
    create: {
      id: generatedId,
      name: sourceName,
      platform: "Web",
      baseUrl: origin,
      sourceGroup: "general",
      priority: 0,
      notes: "Auto-created by footbmac_source_researcher.",
      searchTemplates: [],
      updatedAt: new Date(),
    },
  });
  return source.id;
}

async function clearFootbMacSourcePageRecords(tx: any, sourcePageId: string) {
  await tx.footbMacAnalysisBlock.deleteMany({ where: { sourcePageId } });
  await tx.footbMacVisualEvidence.deleteMany({ where: { sourcePageId } });
  await tx.footbMacStatsBlock.deleteMany({ where: { sourcePageId } });
  await tx.footbMacTeamSheet.deleteMany({ where: { sourcePageId } });
  await tx.footbMacMatchMetadataBlock.deleteMany({ where: { sourcePageId } });
  await tx.footbMacMatchEvent.deleteMany({ where: { sourcePageId } });
  await tx.footbMacSourceAudit.deleteMany({ where: { sourcePageId } });
  await tx.footbMacRawSourceArtifact.deleteMany({ where: { sourcePageId } });
  await tx.footbMacSourceFragment.deleteMany({ where: { sourcePageId } });
  await tx.footbMacRawSourceText.deleteMany({ where: { sourcePageId } });
}

async function persistFootbMacResearchToSql(input: {
  args: any;
  context: ToolExecutionContext;
  planner: any;
  pageReads: any[];
  structuredRecords: Record<string, any[]>;
  paths: Record<string, string>;
  counts: Record<string, number>;
}) {
  const persistEnabled = input.args?.persistToSql !== false && input.args?.persist_to_sql !== false;
  if (!persistEnabled) return { status: "SKIPPED", reason: "persistToSql_false" };
  const fixture = input.planner.fixture || parseFixtureFromArgs(input.args || {});
  const pages = (input.pageReads || []).filter((page) => page && typeof page === "object");
  if (!fixture.Fixture || !fixture.Competition || !fixture.Year) return { status: "SKIPPED", reason: "missing_fixture_competition_or_year" };

  try {
    const db = getFootbMacPrisma();
    return await db.$transaction(async (tx: any) => {
      const run = await tx.footbMacResearchRun.create({
        data: {
          sessionId: input.context.sessionId,
          workflowId: input.context.workflowId || null,
          taskId: input.context.taskId || null,
          agentId: input.context.agentId || null,
          fixturePrompt: fixture.fixturePrompt || fixture.Fixture,
          status: "running",
          allowedTools: ["footbmac_source_researcher"],
          toolConfig: {
            fetchStrategy: input.args?.fetchStrategy || input.args?.fetch_strategy || null,
            validationMode: input.args?.validationMode || input.args?.validation_mode || null,
            maxPages: input.args?.maxPages || input.args?.max_pages || null,
          },
          inputPayload: input.args || {},
        },
      });

      const fixtureRow = await tx.footbMacFixture.upsert({
        where: { fixtureKey: footbmacFixtureKey(fixture) },
        update: {
          fixturePrompt: fixture.fixturePrompt || fixture.Fixture,
          homeTeam: fixture.homeTeam || fixture.Fixture,
          awayTeam: fixture.awayTeam || "",
          competition: fixture.Competition,
          year: fixture.Year,
          updatedAt: new Date(),
        },
        create: {
          fixtureKey: footbmacFixtureKey(fixture),
          fixturePrompt: fixture.fixturePrompt || fixture.Fixture,
          homeTeam: fixture.homeTeam || fixture.Fixture,
          awayTeam: fixture.awayTeam || "",
          competition: fixture.Competition,
          year: fixture.Year,
        },
      });

      const inserted = {
        searchAttempts: 0,
        sourcePages: 0,
        rawSourceTexts: 0,
        sourceFragments: 0,
        matchMetadataBlocks: 0,
        teamSheets: 0,
        matchEvents: 0,
        analysisBlocks: 0,
        statsBlocks: 0,
        visualEvidence: 0,
        sourceAudits: 0,
        scriptWriterPackets: 0,
      };
      const sourcePageIds: string[] = [];

      for (const page of pages) {
        const sourceUrl = firstString(page.sourceUrl, page.url, page.requestedUrl);
        if (!sourceUrl) continue;
        const sourceId = await resolveFootbMacSourceId(tx, page);
        const sourceName = firstString(page.sourceName, page.source, page.profileName, sourceId);
        const accessStatusId = sqlAccessStatusId(page);
        const pageTypeId = sqlPageTypeId(page.pageType);
        let searchAttemptId: string | null = null;
        if (page.searchQuery) {
          const attempt = await tx.footbMacSourceSearchAttempt.create({
            data: {
              runId: run.id,
              fixtureId: fixtureRow.id,
              sourceId,
              query: String(page.searchQuery),
              toolUsed: page.discoveryMethod || "footbmac_source_researcher",
              searchEngine: page.chromeSearchEngine || null,
              statusId: accessStatusId,
              resultCount: 1,
              selectedUrl: sourceUrl,
              rawResults: {
                discoveryMethod: page.discoveryMethod || null,
                sourcePageProfileId: page.sourcePageProfileId || null,
              },
            },
          });
          searchAttemptId = attempt.id;
          inserted.searchAttempts += 1;
        }

        const rawForPage = recordsForSourceUrl(input.structuredRecords.RawSourceText || [], sourceUrl)[0];
        const fullText = cleanFootbMacText(rawForPage?.text || page.readableText || page.readableTextPacket || "");
        const usableText = cleanFootbMacText(rawForPage?.usableText || page.usableText || mainArticleText(fullText));
        const rawTextStorage = {
          sourceTextPath: rawForPage?.sourceTextPath || null,
          usableTextPath: rawForPage?.usableTextPath || null,
          textHash: rawForPage?.textHash || (fullText ? hashText(fullText) : null),
          usableTextHash: rawForPage?.usableTextHash || (usableText ? hashText(usableText) : null),
          charCount: rawForPage?.charCount || fullText.length || null,
          usableTextCharCount: rawForPage?.usableTextCharCount || usableText.length || null,
          textPacketCharSize: rawForPage?.textPacketCharSize || FOOTBMAC_TEXT_PACKET_CHARS,
          textPacketCount: rawForPage?.textPacketCount || (fullText ? Math.max(1, Math.ceil(fullText.length / FOOTBMAC_TEXT_PACKET_CHARS)) : null),
        };

        const sourcePage = await tx.footbMacSourcePage.upsert({
          where: { fixtureId_url: { fixtureId: fixtureRow.id, url: sourceUrl } },
          update: {
            sourceId,
            searchAttemptId,
            canonicalUrl: sourceUrl,
            title: page.title || null,
            publishedAt: dateOrNull(page.validation?.pageDate),
            pageTypeId,
            accessStatusId,
            exactFixtureMatch: page.accepted === true,
            sourceMatchConfidence: page.accepted === true ? 0.9 : 0.35,
            sourceMetadata: {
              sourcePageProfileId: page.sourcePageProfileId || null,
              profileName: page.profileName || null,
              validation: page.validation || {},
              warnings: page.warnings || [],
              rejectionReasons: page.rejectionReasons || [],
              fetchMethod: page.fetchMethod || null,
              textCharCount: page.textCharCount || null,
              rawTextStorage,
            },
            fetchedAt: new Date(),
            updatedAt: new Date(),
          },
          create: {
            fixtureId: fixtureRow.id,
            sourceId,
            searchAttemptId,
            url: sourceUrl,
            canonicalUrl: sourceUrl,
            title: page.title || null,
            publishedAt: dateOrNull(page.validation?.pageDate),
            pageTypeId,
            accessStatusId,
            exactFixtureMatch: page.accepted === true,
            sourceMatchConfidence: page.accepted === true ? 0.9 : 0.35,
            sourceMetadata: {
              sourcePageProfileId: page.sourcePageProfileId || null,
              profileName: page.profileName || null,
              validation: page.validation || {},
              warnings: page.warnings || [],
              rejectionReasons: page.rejectionReasons || [],
              fetchMethod: page.fetchMethod || null,
              textCharCount: page.textCharCount || null,
              rawTextStorage,
            },
            fetchedAt: new Date(),
          },
        });
        inserted.sourcePages += 1;
        sourcePageIds.push(sourcePage.id);

        await clearFootbMacSourcePageRecords(tx, sourcePage.id);

        const fragmentRows: any[] = [];
        const segments = textToSegments(usableText);
        const maxFragments = Math.max(1, Math.min(5000, Number(input.args?.maxSourceFragments || input.args?.max_source_fragments || 2000)));
        for (let index = 0; index < Math.min(segments.length, maxFragments); index += 1) {
          const fragmentText = fullQuoteText(segments[index]);
          const primaryRecordTypeId = recordTypeForSegment(fragmentText);
          const fragment = await tx.footbMacSourceFragment.create({
            data: {
              runId: run.id,
              sourceId,
              sourceName,
              sourceUrl,
              sourcePageId: sourcePage.id,
              rawSourceTextId: null,
              fragmentIndex: index + 1,
              fragmentText,
              fragmentHash: hashText(fragmentText),
              assignmentStatusId: primaryRecordTypeId ? "assigned" : "unassigned",
              primaryRecordTypeId,
              confidence: primaryRecordTypeId ? 0.66 : null,
            },
          });
          fragmentRows.push(fragment);
          inserted.sourceFragments += 1;
        }

        for (const record of recordsForSourceUrl(input.structuredRecords.MatchMetadata || [], sourceUrl)) {
          await tx.footbMacMatchMetadataBlock.create({
            data: {
              fixtureId: fixtureRow.id,
              runId: run.id,
              sourceId,
              sourceName,
              sourcePageId: sourcePage.id,
              sourceFragmentId: findFragmentIdForQuote(fragmentRows, record.quoteText),
              homeTeam: record.homeTeam || fixture.homeTeam || null,
              awayTeam: record.awayTeam || fixture.awayTeam || null,
              competition: record.competition || fixture.Competition || null,
              year: record.year || fixture.Year || null,
              matchDate: dateOrNull(record.matchDate),
              score: record.score || null,
              quoteText: record.quoteText || null,
              sourceUrl,
              confidence: Number(record.confidence || 0.75),
              metadata: record,
            },
          });
          inserted.matchMetadataBlocks += 1;
        }

        for (const record of recordsForSourceUrl(input.structuredRecords.TeamSheets || [], sourceUrl)) {
          const teamName = firstString(record.teamName, record.team);
          if (!teamName) continue;
          await tx.footbMacTeamSheet.create({
            data: {
              fixtureId: fixtureRow.id,
              runId: run.id,
              sourceId,
              sourceName,
              sourcePageId: sourcePage.id,
              sourceFragmentId: findFragmentIdForQuote(fragmentRows, record.quoteText),
              teamName,
              side: record.side || null,
              formation: record.formation || null,
              defenders: Number.isFinite(Number(record.defenders)) ? Number(record.defenders) : null,
              midfielders: Number.isFinite(Number(record.midfielders)) ? Number(record.midfielders) : null,
              forwards: Number.isFinite(Number(record.forwards)) ? Number(record.forwards) : null,
              baseShape: record.baseShape || record.formation || null,
              lineup: record.lineup || undefined,
              quoteText: record.quoteText || null,
              sourceUrl,
              confidence: Number(record.confidence || 0.65),
              metadata: record,
            },
          });
          inserted.teamSheets += 1;
        }

        const eventByOriginalKey = new Map<string, any>();
        const sourceEventPrefix = safeSqlId(sourceId, "source").slice(0, 32);
        for (const record of recordsForSourceUrl(input.structuredRecords.MatchEvents || [], sourceUrl)) {
          const originalKey = firstString(record.eventKey) || `event-${inserted.matchEvents + 1}`;
          const eventKey = `${sourceEventPrefix}_${safeSqlId(originalKey, "event")}`;
          const event = await tx.footbMacMatchEvent.upsert({
            where: { fixtureId_eventKey: { fixtureId: fixtureRow.id, eventKey } },
            update: {
              runId: run.id,
              sourceId,
              sourceName,
              eventTypeId: sqlEventTypeId(record.eventType),
              minute: record.minute || null,
              phaseId: record.phase ? sqlPhaseId(record.phase, "full_match") : null,
              team: record.team || null,
              player: record.player || null,
              eventSummary: record.eventSummary || record.evidenceSummary || eventSummaryFromQuote(record.quoteText || ""),
              sourcePageId: sourcePage.id,
              sourceFragmentId: findFragmentIdForQuote(fragmentRows, record.quoteText),
              quoteText: record.quoteText || null,
              sourceUrl,
              confidence: Number(record.confidence || 0.55),
              metadata: { ...record, originalEventKey: originalKey, timeAnchor: record.timeAnchor || null },
              updatedAt: new Date(),
            },
            create: {
              fixtureId: fixtureRow.id,
              runId: run.id,
              sourceId,
              sourceName,
              eventKey,
              eventTypeId: sqlEventTypeId(record.eventType),
              minute: record.minute || null,
              phaseId: record.phase ? sqlPhaseId(record.phase, "full_match") : null,
              team: record.team || null,
              player: record.player || null,
              eventSummary: record.eventSummary || record.evidenceSummary || eventSummaryFromQuote(record.quoteText || ""),
              sourcePageId: sourcePage.id,
              sourceFragmentId: findFragmentIdForQuote(fragmentRows, record.quoteText),
              quoteText: record.quoteText || null,
              sourceUrl,
              confidence: Number(record.confidence || 0.55),
              metadata: { ...record, originalEventKey: originalKey, timeAnchor: record.timeAnchor || null },
            },
          });
          eventByOriginalKey.set(originalKey, event);
          eventByOriginalKey.set(eventKey, event);
          inserted.matchEvents += 1;
        }

        for (const record of recordsForSourceUrl(input.structuredRecords.AnalysisBlocks || [], sourceUrl)) {
          const linkedEvent = record.eventLink ? eventByOriginalKey.get(record.eventLink) || null : null;
          await tx.footbMacAnalysisBlock.create({
            data: {
              fixtureId: fixtureRow.id,
              runId: run.id,
              sourceId,
              sourceName,
              sourcePageId: sourcePage.id,
              sourceFragmentId: findFragmentIdForQuote(fragmentRows, record.quoteText),
              analysisTypeId: sqlAnalysisTypeId(record.analysisType),
              phaseId: sqlPhaseId(record.phase, "full_match"),
              timeAnchor: record.timeAnchor || null,
              eventId: linkedEvent?.id || null,
              eventLink: record.eventLink || null,
              team: record.team || null,
              claim: record.claim || record.evidenceSummary || eventSummaryFromQuote(record.quoteText || ""),
              evidenceSummary: record.evidenceSummary || null,
              quoteText: record.quoteText || null,
              sourceUrl,
              confidence: Number(record.confidence || 0.6),
              metadata: record,
            },
          });
          inserted.analysisBlocks += 1;
        }

        for (const record of recordsForSourceUrl(input.structuredRecords.StatsBlocks || [], sourceUrl)) {
          const statName = firstString(record.statName, record.name);
          const statValue = firstString(record.statValue, record.value);
          if (!statName || !statValue) continue;
          await tx.footbMacStatsBlock.create({
            data: {
              fixtureId: fixtureRow.id,
              runId: run.id,
              sourceId,
              sourceName,
              sourcePageId: sourcePage.id,
              sourceFragmentId: findFragmentIdForQuote(fragmentRows, record.quoteText),
              phaseId: record.phase ? sqlPhaseId(record.phase, "full_match") : null,
              timeAnchor: record.timeAnchor || null,
              teamName: record.teamName || record.team || null,
              statName,
              statValue,
              numericValue: Number.isFinite(Number(record.numericValue)) ? Number(record.numericValue) : null,
              statUnit: record.statUnit || null,
              quoteText: record.quoteText || null,
              sourceUrl,
              confidence: Number(record.confidence || 0.6),
              metadata: record,
            },
          });
          inserted.statsBlocks += 1;
        }

        for (const record of recordsForSourceUrl(input.structuredRecords.VisualEvidence || [], sourceUrl)) {
          const linkedEvent = record.eventLink ? eventByOriginalKey.get(record.eventLink) || null : null;
          await tx.footbMacVisualEvidence.create({
            data: {
              fixtureId: fixtureRow.id,
              runId: run.id,
              sourceId,
              sourceName,
              sourcePageId: sourcePage.id,
              sourceFragmentId: findFragmentIdForQuote(fragmentRows, record.quoteText || record.caption),
              phaseId: record.phase ? sqlPhaseId(record.phase, "full_match") : null,
              eventId: linkedEvent?.id || null,
              evidenceType: record.evidenceType || "source_visual",
              caption: record.caption || null,
              description: record.description || null,
              sourceUrl,
              metadata: record,
            },
          });
          inserted.visualEvidence += 1;
        }

        const issueTypeId = sqlIssueTypeId(page);
        await tx.footbMacSourceAudit.create({
          data: {
            runId: run.id,
            fixtureId: fixtureRow.id,
            sourceId,
            sourcePageId: sourcePage.id,
            accessStatusId,
            issueTypeId,
            message: page.accepted === true ? "Accepted source page; full text and extracted records persisted." : "Source page was not accepted; audit retained.",
            details: {
              status: page.status || null,
              warnings: page.warnings || [],
              rejectionReasons: page.rejectionReasons || [],
              fetchMethod: page.fetchMethod || null,
              textCharCount: page.textCharCount || null,
              sourceUrl,
            },
          },
        });
        inserted.sourceAudits += 1;
      }

      await tx.footbMacScriptWriterPacket.create({
        data: {
          fixtureId: fixtureRow.id,
          runId: run.id,
          packetType: "research_sql_snapshot",
          status: "ready",
          payload: {
            structuredRecordCounts: input.counts,
            sourcePageIds,
            paths: input.paths,
          },
          storagePath: input.paths.structuredResearchPath || null,
        },
      });
      inserted.scriptWriterPackets += 1;

      await tx.footbMacResearchRun.update({
        where: { id: run.id },
        data: {
          status: "completed",
          completedAt: new Date(),
          outputPayload: {
            structuredRecordCounts: input.counts,
            inserted,
            fixtureId: fixtureRow.id,
            sourcePageIds,
            paths: input.paths,
          },
        },
      });

      return {
        status: "PERSISTED",
        runId: run.id,
        fixtureId: fixtureRow.id,
        sourcePageIds,
        inserted,
      };
    }, { timeout: 60000 });
  } catch (error: any) {
    return {
      status: "FAILED",
      error: error?.message || String(error),
    };
  }
}

function urlHost(value: string) {
  try {
    return new URL(value).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

function isLikelySearchOrFeedUrl(value: string) {
  try {
    const url = new URL(value);
    const path = url.pathname.toLowerCase();
    return path.includes("/search/")
      || path.includes("/feed/")
      || path.endsWith("/feed")
      || path.includes("/rss")
      || path.includes("/tag/")
      || path.includes("/category/")
      || url.searchParams.has("s")
      || url.searchParams.has("q");
  } catch {
    return true;
  }
}

function inferPlannedPageForUrl(url: string, plannedPages: any[]) {
  const host = urlHost(url);
  if (!host) return null;
  return plannedPages.find((page: any) => {
    const baseHost = urlHost(page?.baseUrl || "");
    return baseHost && (host === baseHost || host.endsWith("." + baseHost));
  }) || null;
}

function sourceResearchCandidatePages(args: any, planner: any) {
  const plannedPages = Array.isArray(planner?.pages) ? planner.pages : [];
  const rawCandidates = [
    ...(Array.isArray(args?.candidatePages) ? args.candidatePages : []),
    ...(Array.isArray(args?.candidate_pages) ? args.candidate_pages : []),
    ...(Array.isArray(args?.candidateUrls) ? args.candidateUrls.map((url: any) => ({ url })) : []),
    ...(Array.isArray(args?.candidate_urls) ? args.candidate_urls.map((url: any) => ({ url })) : []),
  ];
  const seen = new Set<string>();
  const candidates = [];
  for (const item of rawCandidates) {
    const candidate = typeof item === "string" ? { url: item } : (item || {});
    const url = firstString(candidate.url, candidate.sourceUrl, candidate.link, candidate.href);
    if (!url || seen.has(url)) continue;
    if (isLikelySearchOrFeedUrl(url)) continue;
    seen.add(url);
    const planned = inferPlannedPageForUrl(url, plannedPages);
    candidates.push({
      url,
      sourceName: firstString(candidate.sourceName, candidate.source, candidate.title, planned?.sourceName) || "Candidate Source Page",
      sourceId: firstString(candidate.sourceId, candidate.source_id, planned?.sourceId),
      sourcePageProfileId: firstString(candidate.sourcePageProfileId, candidate.source_page_profile_id, planned?.sourcePageProfileId),
      profileName: firstString(candidate.profileName, candidate.profile_name, planned?.profileName),
      pageType: firstString(candidate.pageType, candidate.expectedPageType, planned?.pageType),
      searchQuery: firstString(candidate.searchQuery, candidate.query),
      discoveryMethod: firstString(candidate.discoveryMethod, candidate.discovery_method),
      plannedSource: planned || null,
    });
  }
  return candidates;
}

function chromeSearchEngines(args: any) {
  const value = firstString(args?.chromeSearchEngine, args?.chrome_search_engine, args?.searchEngine, args?.search_engine).toLowerCase();
  if (value === "google" || value === "bing") return [value];
  return ["google", "bing"];
}

function chromeSearchUrl(query: string, engine: string) {
  const encoded = encodeURIComponent(query);
  return engine === "bing"
    ? `https://www.bing.com/search?q=${encoded}`
    : `https://www.google.com/search?q=${encoded}`;
}

function cleanSearchResultUrl(href: string, engine: string) {
  const decoded = decodeHtmlEntities(String(href || "")).trim();
  if (!decoded || decoded.startsWith("#") || decoded.startsWith("javascript:") || decoded.startsWith("mailto:")) return "";
  try {
    const base = engine === "bing" ? "https://www.bing.com" : "https://www.google.com";
    const parsed = new URL(decoded, base);
    if (engine === "google" && parsed.hostname.includes("google.") && parsed.pathname === "/url") {
      const q = parsed.searchParams.get("q") || parsed.searchParams.get("url") || "";
      if (q) return q;
    }
    if (engine === "bing" && parsed.hostname.includes("bing.com") && parsed.pathname.startsWith("/ck/")) {
      const u = parsed.searchParams.get("u") || "";
      if (u.startsWith("a1")) {
        try {
          return Buffer.from(u.slice(2), "base64").toString("utf8");
        } catch {
          return "";
        }
      }
    }
    if (!/^https?:$/i.test(parsed.protocol)) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function isSearchEngineUrl(url: string) {
  const host = urlHost(url);
  return !host
    || host.includes("google.")
    || host.includes("bing.com")
    || host.includes("microsoft.com")
    || host.includes("gstatic.com")
    || host.includes("googleusercontent.com")
    || host.includes("doubleclick.net");
}

function resultUrlsFromSearchHtml(html: string, engine: string) {
  const urls: string[] = [];
  const seen = new Set<string>();
  const hrefPattern = /\bhref\s*=\s*["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = hrefPattern.exec(html))) {
    const url = cleanSearchResultUrl(match[1], engine);
    if (!url || isSearchEngineUrl(url) || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

function searchPageChallengeReason(html: string) {
  const lower = normalizedText(html.slice(0, 8000));
  if (lower.includes("one last step") || lower.includes("solve the challenge") || lower.includes("turnstile")) return "search_engine_challenge_page";
  if (lower.includes("unusual traffic") || lower.includes("not a robot") || lower.includes("captcha")) return "search_engine_captcha";
  if (lower.includes("enable javascript") && lower.includes("continue")) return "search_engine_js_challenge";
  return "";
}

function plannedSearchJobs(planner: any, maxQueries: number) {
  const pages = Array.isArray(planner?.pages) ? planner.pages : [];
  const jobs: any[] = [];
  for (const page of pages) {
    for (const query of Array.isArray(page?.searchQueries) ? page.searchQueries : []) {
      if (query) jobs.push({ query, plannedSource: page });
      if (jobs.length >= maxQueries) return jobs;
    }
  }
  return jobs;
}

async function runChromeSearchFallback(args: any, planner: any) {
  const enabled = args?.enableChromeSearch !== false && args?.enable_chrome_search !== false;
  if (!enabled) return { status: "DISABLED", candidatePages: [], queryAttempts: [] };
  const engines = chromeSearchEngines(args || {});
  const maxQueries = Math.max(1, Math.min(20, Number(args?.maxChromeSearchQueries || args?.max_chrome_search_queries || 4)));
  const maxResultsPerQuery = Math.max(1, Math.min(10, Number(args?.maxChromeResultsPerQuery || args?.max_chrome_results_per_query || 2)));
  const maxCandidates = Math.max(1, Math.min(50, Number(args?.maxPages || args?.max_pages || 10)));
  const timeoutMs = Math.max(5000, Math.min(60000, Number(args?.chromeSearchTimeoutMs || args?.chrome_search_timeout_ms || args?.timeoutMs || args?.timeout_ms || 20000)));
  const jobs = plannedSearchJobs(planner, maxQueries);
  const queryAttempts: any[] = [];
  const candidatePages: any[] = [];
  const seenUrls = new Set<string>();
  for (const job of jobs) {
    for (const engine of engines) {
      const searchUrl = chromeSearchUrl(job.query, engine);
      try {
        const fetched = await fetchPageWithChrome(searchUrl, args || {}, timeoutMs);
        const challengeReason = searchPageChallengeReason(fetched.text || "");
        const resultUrls = resultUrlsFromSearchHtml(fetched.text || "", engine);
        const acceptedUrls = [];
        for (const resultUrl of resultUrls) {
          const planned = inferPlannedPageForUrl(resultUrl, Array.isArray(planner?.pages) ? planner.pages : []);
          if (isLikelySearchOrFeedUrl(resultUrl)) continue;
          if (!planned || seenUrls.has(resultUrl)) continue;
          seenUrls.add(resultUrl);
          acceptedUrls.push(resultUrl);
          candidatePages.push({
            url: resultUrl,
            sourceName: planned.sourceName,
            sourceId: planned.sourceId,
            sourcePageProfileId: planned.sourcePageProfileId,
            profileName: planned.profileName,
            pageType: planned.pageType,
            searchQuery: job.query,
            discoveryMethod: "chrome_search",
            chromeSearchEngine: engine,
            plannedSource: planned,
          });
          if (acceptedUrls.length >= maxResultsPerQuery || candidatePages.length >= maxCandidates) break;
        }
        queryAttempts.push({
          query: job.query,
          engine,
          searchUrl,
          status: challengeReason ? "blocked_or_challenged" : "completed",
          challengeReason: challengeReason || undefined,
          discoveredUrlCount: resultUrls.length,
          acceptedUrlCount: acceptedUrls.length,
          acceptedUrls,
        });
      } catch (error: any) {
        queryAttempts.push({
          query: job.query,
          engine,
          searchUrl,
          status: "failed",
          error: error?.message || String(error),
        });
      }
      if (candidatePages.length >= maxCandidates) break;
    }
    if (candidatePages.length >= maxCandidates) break;
  }
  const challenged = queryAttempts.some((attempt) => attempt.status === "blocked_or_challenged");
  return {
    status: candidatePages.length ? "COMPLETED_WITH_CANDIDATES" : (challenged ? "BLOCKED_OR_CHALLENGED" : "COMPLETED_NO_CANDIDATES"),
    engines,
    candidatePages,
    queryAttempts,
  };
}

async function runSourceSiteSearchFallback(args: any, planner: any) {
  const enabled = args?.enableSourceSiteSearch !== false && args?.enable_source_site_search !== false;
  if (!enabled) return { status: "DISABLED", candidatePages: [], queryAttempts: [] };
  const fixture = parseFixtureFromArgs(args || {});
  const maxQueries = Math.max(1, Math.min(8, Number(args?.maxSourceSiteSearchQueries || args?.max_source_site_search_queries || args?.maxChromeSearchQueries || 3)));
  const maxCandidates = Math.max(1, Math.min(50, Number(args?.maxPages || args?.max_pages || 10)));
  const jobs = plannedSearchJobs(planner, maxQueries);
  const candidatePages: any[] = [];
  const queryAttempts: any[] = [];
  const seenUrls = new Set<string>();

  for (const job of jobs) {
    const page = job.plannedSource || {};
    let origin = "";
    try {
      origin = new URL(page.baseUrl || page.url || page.sourceUrl).origin;
    } catch {
      queryAttempts.push({ query: job.query, status: "SKIPPED_NO_BASE_URL" });
      continue;
    }
    const host = urlHost(origin);
    const searchTerms = String(job.query || "")
      .replace(/site:\S+/gi, " ")
      .replace(/["]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const searchUrl = `${origin}/?s=${encodeURIComponent(searchTerms)}`;
    try {
      const fetched = await fetchPage(searchUrl, 15000);
      const urls = Array.from(String(fetched.text || "").matchAll(/href=["']([^"']+)["']/gi))
        .map((match) => decodeHtmlEntities(match[1]))
        .map((href) => {
          try {
            return new URL(href, origin).toString();
          } catch {
            return "";
          }
        })
        .filter((href) => href && urlHost(href) === host)
        .filter((href) => !isLikelySearchOrFeedUrl(href))
        .filter((href) => !/[?#](comment|respond|share|utm_|replytocom)/i.test(href))
        .filter((href) => !/\/(?:tag|category|author|wp-content|wp-json|page)\/?/i.test(new URL(href).pathname));
      const acceptedUrls: string[] = [];
      for (const href of urls) {
        const key = href.replace(/\/$/, "");
        if (seenUrls.has(key)) continue;
        const haystack = normalizedText(href);
        const homeHit = fixture.homeTeam ? haystack.includes(normalizedText(fixture.homeTeam)) : true;
        const awayHit = fixture.awayTeam ? haystack.includes(normalizedText(fixture.awayTeam)) : true;
        const yearHit = fixture.Year ? haystack.includes(normalizedText(fixture.Year)) : true;
        if (!homeHit || !awayHit || !yearHit) continue;
        seenUrls.add(key);
        acceptedUrls.push(href);
        candidatePages.push({
          url: href,
          sourceName: page.source || page.sourceName || page.profileName,
          sourceId: page.sourceId,
          sourcePageProfileId: page.sourcePageProfileId,
          profileName: page.profileName,
          pageType: page.pageType,
          searchQuery: job.query,
          discoveryMethod: "source_site_search",
          sourceSiteSearchUrl: searchUrl,
          plannedSource: page,
        });
        if (candidatePages.length >= maxCandidates) break;
      }
      queryAttempts.push({ query: job.query, searchUrl, status: acceptedUrls.length ? "FOUND" : "NO_MATCHING_RESULTS", discoveredUrlCount: urls.length, acceptedUrlCount: acceptedUrls.length, acceptedUrls });
    } catch (error: any) {
      queryAttempts.push({ query: job.query, searchUrl, status: "FAILED", error: error?.message || String(error) });
    }
    if (candidatePages.length >= maxCandidates || candidatePages.length) break;
  }

  return {
    status: candidatePages.length ? "FOUND" : "NO_MATCHING_RESULTS",
    candidatePages,
    queryAttempts,
  };
}

async function runFootbMacSourceTextPacketReader(args: any) {
  const packetSizeChars = Math.max(1000, Math.min(30000, Number(args?.packetSizeChars || args?.packet_size_chars || FOOTBMAC_TEXT_PACKET_CHARS)));
  const packetIndex = Math.max(1, Number(args?.packetIndex || args?.packet_index || 1));
  const rawIndex = Math.max(0, Number(args?.rawSourceIndex || args?.raw_source_index || 1) - 1);
  const useUsableText = args?.useUsableText === true || args?.use_usable_text === true;
  let sourceTextPath = firstString(args?.sourceTextPath, args?.source_text_path, args?.textPath, args?.filePath);
  let sourceName = firstString(args?.sourceName, args?.source_name);
  let sourceUrl = firstString(args?.sourceUrl, args?.source_url);
  let text = "";

  if (sourceTextPath) {
    sourceTextPath = resolve(sourceTextPath);
    text = await readFile(sourceTextPath, "utf8");
  } else {
    const structuredResearchPath = firstString(args?.structuredResearchPath, args?.structured_research_path);
    if (!structuredResearchPath) {
      return {
        status: "MISSING_SOURCE_TEXT",
        error: "Provide sourceTextPath or structuredResearchPath.",
      };
    }
    const structured = JSON.parse(await readFile(resolve(structuredResearchPath), "utf8"));
    const rawRows = Array.isArray(structured?.RawSourceText) ? structured.RawSourceText : [];
    const wantedUrl = normalizedText(sourceUrl);
    const raw = wantedUrl
      ? rawRows.find((row: any) => normalizedText(row?.sourceUrl) === wantedUrl) || rawRows[rawIndex]
      : rawRows[rawIndex];
    if (!raw) {
      return {
        status: "RAW_SOURCE_TEXT_NOT_FOUND",
        structuredResearchPath,
        rawSourceIndex: rawIndex + 1,
        sourceUrl: sourceUrl || null,
      };
    }
    sourceName = sourceName || raw.sourceName || "";
    sourceUrl = sourceUrl || raw.sourceUrl || "";
    if (useUsableText && raw.usableTextPath) {
      sourceTextPath = resolve(raw.usableTextPath);
      text = await readFile(sourceTextPath, "utf8");
    } else if (raw.sourceTextPath) {
      sourceTextPath = resolve(raw.sourceTextPath);
      text = await readFile(sourceTextPath, "utf8");
    } else {
      text = String(useUsableText ? raw.usableText || raw.text || "" : raw.text || raw.usableText || "");
    }
  }

  const packetCount = text.length ? Math.max(1, Math.ceil(text.length / packetSizeChars)) : 0;
  if (!text || packetIndex > packetCount) {
    return {
      status: "NO_TEXT_PACKET",
      sourceName,
      sourceUrl,
      sourceTextPath: sourceTextPath || null,
      packetIndex,
      packetCount,
      packetSizeChars,
      charCount: text.length,
      textPacket: "",
      hasNextPacket: false,
      nextPacketIndex: null,
      allPacketsDelivered: packetCount > 0 && packetIndex > packetCount,
    };
  }

  const startChar = (packetIndex - 1) * packetSizeChars;
  const endChar = Math.min(text.length, startChar + packetSizeChars);
  return {
    status: "TEXT_PACKET_READY",
    sourceName,
    sourceUrl,
    sourceTextPath: sourceTextPath || null,
    packetIndex,
    packetCount,
    packetSizeChars,
    startChar,
    endChar,
    charCount: text.length,
    textPacket: text.slice(startChar, endChar),
    hasNextPacket: packetIndex < packetCount,
    nextPacketIndex: packetIndex < packetCount ? packetIndex + 1 : null,
    allPacketsDelivered: packetIndex >= packetCount,
  };
}

async function runFootbMacSourceResearcher(args: any, context: ToolExecutionContext) {
  const planner = await runFootbMacSourceQueryPlanner(args || {});
  const maxPages = Math.max(0, Math.min(50, Number(args?.maxPages || args?.max_pages || 10)));
  const providedPages = (Array.isArray(args?.pages) ? args.pages : [])
    .map(normalizePageResult)
    .filter((page: any) => page && typeof page === "object");
  let candidates = sourceResearchCandidatePages(args || {}, planner).slice(0, maxPages);
  let siteSearch: any = { status: "SKIPPED", candidatePages: [], queryAttempts: [] };
  let chromeSearch: any = { status: "SKIPPED", candidatePages: [], queryAttempts: [] };
  if (!candidates.length && !providedPages.length) {
    siteSearch = await runSourceSiteSearchFallback(args || {}, planner);
    candidates = (Array.isArray(siteSearch.candidatePages) ? siteSearch.candidatePages : []).slice(0, maxPages);
  }
  if (!candidates.length && !providedPages.length) {
    chromeSearch = await runChromeSearchFallback(args || {}, planner);
    candidates = (Array.isArray(chromeSearch.candidatePages) ? chromeSearch.candidatePages : []).slice(0, maxPages);
  }
  const pageReads = [...providedPages];
  for (const candidate of candidates) {
    const alreadyRead = pageReads.some((page: any) => String(page?.sourceUrl || page?.url || page?.requestedUrl || "") === candidate.url);
    if (alreadyRead) continue;
    pageReads.push(await runFootbMacSourcePageReader({
      ...args,
      url: candidate.url,
      sourceName: candidate.sourceName,
      sourceId: candidate.sourceId,
      sourcePageProfileId: candidate.sourcePageProfileId,
      profileName: candidate.profileName,
      pageType: candidate.pageType,
      searchQuery: candidate.searchQuery,
      discoveryMethod: candidate.discoveryMethod,
      plannedSource: candidate.plannedSource,
      includeFullText: true,
      maxQuoteCandidates: args?.maxQuoteCandidates || args?.max_quote_candidates || 20,
      validationMode: args?.validationMode || args?.validation_mode,
    }));
  }
  const packets = runFootbMacSourcePacketWriter({
    ...args,
    pages: pageReads,
    maxQuotesPerPage: args?.maxQuotesPerPage || args?.max_quotes_per_page || 8,
  });
  const needsSearch = !candidates.length && !providedPages.length;
  const outputFolder = await footbmacSessionWorkingDirectory(args || {}, context);
  const sourcePacketsPath = join(outputFolder, "source_packets.json");
  const structuredResearchPath = join(outputFolder, "structured_research.json");
  const sourceAuditPath = join(outputFolder, "source_audit.csv");
  const queryPlanPath = join(outputFolder, "source_query_plan.json");
  const fullStructuredRecords = needsSearch ? emptyFootbMacStructuredRecords() : packets.structuredRecords;
  const rawTextFiles = needsSearch ? [] : await writeFootbMacRawSourceTextFiles(fullStructuredRecords, outputFolder);
  const textReadPlan = needsSearch ? rawTextReadPlan(emptyFootbMacStructuredRecords()) : rawTextReadPlan(fullStructuredRecords);
  const structuredCounts = needsSearch
    ? structuredRecordCounts(emptyFootbMacStructuredRecords())
    : packets.structuredRecordCounts;
  const sqlPersistence = needsSearch
    ? { status: "SKIPPED", reason: "query_plan_only" }
    : await persistFootbMacResearchToSql({
      args,
      context,
      planner,
      pageReads,
      structuredRecords: fullStructuredRecords,
      counts: structuredCounts,
      paths: {
        sourcePacketsPath,
        structuredResearchPath,
        sourceAuditPath,
        queryPlanPath,
      },
    });
  const result = {
    status: needsSearch
      ? "QUERY_PLAN_READY_NEEDS_WEB_SEARCH_RESULTS"
      : textReadPlan.pendingPackets.length
        ? "SOURCE_PACKETS_READY_REQUIRES_TEXT_PACKET_READING"
        : packets.status,
    outputMode: needsSearch ? "query_plan_only" : packets.outputMode,
    fixture: planner.fixture,
    queryPlan: planner,
    siteSearch,
    chromeSearch,
    candidatePageCount: candidates.length,
    pageReadCount: pageReads.length,
    pageReads: pageReads.map(slimFootbMacPageRead),
    sourcePackets: packets.sourcePackets,
    structuredRecords: structuredRecordsForReturn(fullStructuredRecords),
    structuredRecordPackets: structuredRecordPackets(fullStructuredRecords),
    rawTextFiles,
    rawTextReadPlan: textReadPlan,
    auditRows: packets.auditRows,
    acceptedPageCount: packets.acceptedPageCount,
    totalPageCount: packets.totalPageCount,
    totalQuoteCandidates: packets.totalQuoteCandidates,
    structuredRecordCounts: structuredCounts,
    sqlPersistence,
    dataQualityWarnings: needsSearch
      ? ["No page was read yet; this result is only a query plan waiting for web_search candidate URLs."]
      : [
        ...packets.dataQualityWarnings,
        ...(textReadPlan.pendingPackets.length
          ? ["The agent must read every pending raw text packet with footbmac_source_text_packet_reader before final JSON."]
          : []),
        sqlPersistence.status === "PERSISTED"
          ? "FootbMacLab SQL contains source page metadata, file paths, fragments, extracted records, and audit rows; raw full text is saved to files only."
          : "FootbMacLab SQL persistence did not complete; inspect sqlPersistence.",
      ],
    outputFolder,
    sourcePacketsPath,
    structuredResearchPath,
    sourceAuditPath,
    queryPlanPath,
    internalSteps: [
      { tool: "footbmac_source_query_planner", status: planner.status, queryCount: planner.queryCount, sourcePageCount: planner.sourcePageCount },
      { tool: "source_site_search_fallback", status: siteSearch.status, candidatePageCount: Array.isArray(siteSearch.candidatePages) ? siteSearch.candidatePages.length : 0 },
      { tool: "chrome_search_fallback", status: chromeSearch.status, candidatePageCount: Array.isArray(chromeSearch.candidatePages) ? chromeSearch.candidatePages.length : 0 },
      { tool: "footbmac_source_page_reader", status: needsSearch ? "WAITING_FOR_WEB_SEARCH_RESULTS" : "COMPLETED", pageReadCount: pageReads.length },
      { tool: "footbmac_source_packet_writer", status: needsSearch ? "WAITING_FOR_PAGE_READS" : packets.status, acceptedPageCount: packets.acceptedPageCount },
    ],
  };
  await writeFile(queryPlanPath, JSON.stringify(planner, null, 2) + "\n", "utf8");
  await writeFile(sourcePacketsPath, JSON.stringify(result, null, 2) + "\n", "utf8");
  await writeFile(structuredResearchPath, JSON.stringify(fullStructuredRecords, null, 2) + "\n", "utf8");
  await writeFile(sourceAuditPath, rowsToCsv(result.auditRows || []) + "\n", "utf8");
  return result;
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

    if (toolName === "file_backup_worker") {
      const backup = await runFileBackupWorker(args || {});
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_backup_receipt.json",
          content: JSON.stringify(backup, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = backup;
    } else if (toolName === "file_list_generator_worker") {
      const list = await runFileListGeneratorWorker(args || {});
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_file_list.json",
          content: JSON.stringify(list, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = list;
    } else if (toolName === "file_feeder_worker") {
      const feeder = await runFileFeederWorker(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_feeder_result.json",
          content: JSON.stringify(feeder, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = feeder;
    } else if (toolName === "footbmac_assets_collector_worker") {
      const footbmac = await runFootbMacAssetsCollectorWorker(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_footbmac_assets_result.json",
          content: JSON.stringify(footbmac, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = footbmac;
    } else if (toolName === "footbmac_afterfx_import_worker") {
      const afterfx = await runFootbMacAfterFxImportWorker(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_footbmac_afterfx_import_result.json",
          content: JSON.stringify(afterfx, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = afterfx;
    } else if (toolName === "footbmac_movement_prompt_writer" || toolName === "footbmac_move_prompt_2") {
      data = {
        status: "WAITING_FOR_MOVEMENT_PROMPT",
        message: "This interactive tool must run inside a workflow node so CashGrab can open the movement prompt box.",
      };
    } else if (toolName === "footbmac_afterfx_movement_applier") {
      const afterfx = await runFootbMacAfterFxMovementApplier(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_footbmac_afterfx_movement_apply_result.json",
          content: JSON.stringify(afterfx, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = afterfx;
    } else if (toolName === "footbmac_animation_json_writer") {
      const writer = await runFootbMacAnimationJsonWriter(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_footbmac_animation_json_writer_result.json",
          content: JSON.stringify(writer, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = writer;
    } else if (toolName === "footbmac_scene_prompt_feeder") {
      const feeder = await runFootbMacScenePromptFeeder(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_footbmac_scene_prompt_feeder_result.json",
          content: JSON.stringify(feeder, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = feeder;
    } else if (toolName === "footbmac_scene_prompt_feeder_ball") {
      const feeder = await runFootbMacScenePromptFeederBall(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_footbmac_scene_prompt_feeder_ball_result.json",
          content: JSON.stringify(feeder, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = feeder;
    } else if (toolName === "footbmac_scene_pair_splitter") {
      const splitter = await runFootbMacScenePairSplitter(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_footbmac_scene_pair_splitter_result.json",
          content: JSON.stringify(splitter, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = splitter;
    } else if (toolName === "footbmac_mp4_batch_renderer") {
      const renderer = await runFootbMacMp4BatchRenderer(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_footbmac_mp4_batch_renderer_result.json",
          content: JSON.stringify(renderer, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = renderer;
    } else if (toolName === "footbmac_source_researcher") {
      const researcher = await runFootbMacSourceResearcher(args || {}, context);
      data = researcher;
    } else if (toolName === "footbmac_source_query_planner") {
      const planner = await runFootbMacSourceQueryPlanner(args || {});
      data = planner;
    } else if (toolName === "footbmac_source_page_reader") {
      const page = await runFootbMacSourcePageReader(args || {});
      data = page;
    } else if (toolName === "footbmac_source_text_packet_reader") {
      const packet = await runFootbMacSourceTextPacketReader(args || {});
      data = packet;
    } else if (toolName === "footbmac_source_packet_writer") {
      const packets = runFootbMacSourcePacketWriter(args || {});
      const outputFolder = await footbmacSessionWorkingDirectory(args || {}, context);
      const sourcePacketsPath = join(outputFolder, "source_packets.json");
      const sourceAuditPath = join(outputFolder, "source_audit.csv");
      const auditCsv = rowsToCsv(packets.auditRows || []) + "\n";
      await writeFile(sourcePacketsPath, JSON.stringify(packets, null, 2) + "\n", "utf8");
      await writeFile(sourceAuditPath, auditCsv, "utf8");
      data = { ...packets, outputFolder, sourcePacketsPath, sourceAuditPath };
    } else if (toolName === "file_migration_intake_worker") {
      const intake = await runFileMigrationIntakeWorker(args || {}, context);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_intake_result.json",
          content: JSON.stringify(intake, null, 2),
          mimeType: "application/json",
        },
      ]);
      data = intake;
    } else if (toolName === "folder_inventory_parser") {
      const manifest = await runFolderWorklistTool(args || {}, { sessionId: context.sessionId });
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_" + String(args?.action || "scan") + ".json",
          content: JSON.stringify(manifest, null, 2),
          mimeType: "application/json",
        },
      ]);
      const files = Array.isArray(manifest.files) ? manifest.files : [];
      const folders = Array.isArray(manifest.folders) ? manifest.folders : [];
      data = {
        status: manifest.status,
        worklistId: manifest.worklistId,
        worklistPath: manifest.worklistPath,
        generatedAt: manifest.generatedAt ?? null,
        updatedAt: manifest.updatedAt ?? null,
        roots: manifest.roots,
        summary: manifest.summary,
        treeText: manifest.treeText,
        folders: folders.slice(0, 500),
        files: files.slice(0, 1000),
        currentFile: manifest.currentFile ?? null,
        fileId: manifest.fileId ?? manifest.currentFile?.fileId ?? null,
        filePath: manifest.filePath ?? manifest.currentFile?.path ?? null,
        relativePath: manifest.relativePath ?? manifest.currentFile?.relativePath ?? null,
        fileType: manifest.fileType ?? manifest.currentFile?.fileType ?? null,
        mimeType: manifest.mimeType ?? manifest.currentFile?.mimeType ?? null,
        preview: manifest.preview ?? manifest.currentFile?.preview ?? null,
        llmDelegationHints: manifest.llmDelegationHints,
        manifestArtifact: artifacts[0] ?? null,
        truncatedForPayload: folders.length > 500 || files.length > 1000,
      };
    } else if (toolName === "read_docx_metadata") {
      if (!args?.filePath) throw new Error(toolName + " needs filePath.");
      data = await readDocxMetadata(args);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_metadata.json",
          content: JSON.stringify(data, null, 2),
          mimeType: "application/json",
        },
      ]);
    } else if (toolName === "read_file_metadata") {
      if (!args?.filePath) throw new Error(toolName + " needs filePath.");
      data = await readFileMetadata(args);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_file_metadata.json",
          content: JSON.stringify(data, null, 2),
          mimeType: "application/json",
        },
      ]);
    } else if (toolName === "read_plain_file") {
      if (!args?.filePath) throw new Error(toolName + " needs filePath.");
      data = await readPlainFile(args);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_plain_text.json",
          content: JSON.stringify(data, null, 2),
          mimeType: "application/json",
        },
      ]);
    } else if (toolName === "write_plain_file") {
      if (!args?.filePath) throw new Error(toolName + " needs filePath.");
      const written = await writePlainFile(args);
      const buffer = await readFile(written.outputPath);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: safeName(written.outputPath.split(/[\\/]/).pop() || title),
          content: buffer,
          mimeType: "text/plain",
        },
      ]);
      data = { ...written, artifact: artifacts[0] ?? null };
    } else if (toolName === "edit_plain_file") {
      if (!args?.filePath) throw new Error(toolName + " needs filePath.");
      const edited = await editPlainFile(args);
      const buffer = await readFile(edited.outputPath);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: safeName(edited.outputPath.split(/[\\/]/).pop() || title),
          content: buffer,
          mimeType: "text/plain",
        },
      ]);
      data = { ...edited, artifact: artifacts[0] ?? null };
    } else if (toolName === "verify_plain_file_changed") {
      data = await verifyPlainFileChanged(args || {});
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_plain_verify.json",
          content: JSON.stringify(data, null, 2),
          mimeType: "application/json",
        },
      ]);
    } else if (["read_docx_text", "read_xlsx_text", "read_pptx_text"].includes(toolName)) {
      if (!args?.filePath) throw new Error(toolName + " needs filePath.");
      data =
        toolName === "read_docx_text"
          ? await readDocxText(args)
          : toolName === "read_xlsx_text"
            ? await readXlsxText(args)
            : await readPptxText(args);
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_text.json",
          content: JSON.stringify(data, null, 2),
          mimeType: "application/json",
        },
      ]);
    } else if (["verify_docx_changed", "verify_xlsx_changed", "verify_pptx_changed"].includes(toolName)) {
      data = await verifyOfficeFileChanged(args || {});
      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: title + "_verify.json",
          content: JSON.stringify(data, null, 2),
          mimeType: "application/json",
        },
      ]);
    } else if (["edit_docx_file", "edit_xlsx_file", "edit_pptx_file", "edit_docx_paragraphs", "edit_xlsx_text", "edit_pptx_text"].includes(toolName)) {
      if (!args?.filePath) throw new Error(toolName + " needs filePath.");
      const extensionTool =
        toolName === "edit_docx_paragraphs" ? "edit_docx_file" :
        toolName === "edit_xlsx_text" ? "edit_xlsx_file" :
        toolName === "edit_pptx_text" ? "edit_pptx_file" :
        toolName;
      if (!isOfficeEditToolForExtension(extensionTool, args.filePath)) {
        throw new Error(toolName + " cannot edit this file extension.");
      }

      const edited =
        toolName === "edit_docx_file"
          ? await editDocxFile(args)
          : toolName === "edit_docx_paragraphs"
            ? await editDocxParagraphs(args)
          : toolName === "edit_xlsx_file"
            ? await editXlsxFile(args)
            : toolName === "edit_xlsx_text"
              ? await editXlsxText(args)
              : toolName === "edit_pptx_text"
                ? await editPptxText(args)
                : await editPptxFile(args);

      artifacts = await saveMany(context, [
        {
          kind: toolName,
          title,
          fileName: edited.fileName,
          content: edited.buffer,
          mimeType: edited.mimeType,
        },
      ]);
      data = {
        status: "OFFICE_FILE_EDITED",
        originalPath: args.filePath,
        outputPath: edited.outputPath,
        fileName: edited.fileName,
        bytes: edited.bytes,
        sha256: edited.sha256,
        changes: edited.changes,
        artifact: artifacts[0] ?? null,
      };
    } else if (toolName === "create_table_artifact") {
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
