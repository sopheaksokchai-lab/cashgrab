import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { logSessionEvent } from "../logging/file-logger";
import { saveSessionArtifact, SavedArtifact } from "../artifacts/artifact-runtime";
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
