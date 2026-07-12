import { Router } from "express";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import { basename, extname, join, relative, resolve } from "node:path";
import { WorkflowRunner, logSessionEvent } from "@repo/core";
import { prisma } from "@repo/database";
import { isSessionRunning, launchResumeRun } from "../run-registry";

export const dataHubRouter = Router();

type ConnectorStatus = "PLANNED" | "READY_FOR_CONFIG" | "CONFIGURED" | "NEEDS_ATTENTION";

interface ConnectorField {
  key: string;
  label: string;
  type: "text" | "password" | "url" | "textarea" | "number";
  required?: boolean;
  placeholder?: string;
}

interface DataHubConnector {
  id: string;
  name: string;
  group: "Microsoft Office" | "CRM" | "Business Intelligence" | "On-Prem" | "Human Agents" | "Messaging" | "Storage" | "Accounting";
  lane: "cloud" | "local" | "on-prem" | "hybrid";
  status: ConnectorStatus;
  description: string;
  extracts: string[];
  requiredInputs: string[];
  configFields?: ConnectorField[];
  config?: Record<string, any>;
  notes?: string;
  updatedAt?: string;
}

const folders = [
  "agents/ai",
  "agents/human",
  "projects",
  "inbox/unassigned",
  "inbox/pending-review",
  "staging/temp",
  "staging/failed",
  "staging/quarantine",
  "audit/model-calls",
  "audit/connector-syncs",
  "audit/human-agent-activity",
  "audit/system",
  "backups/daily",
  "backups/weekly",
  "backups/monthly",
  "config",
];

const defaultConnectors: DataHubConnector[] = [
  {
    id: "microsoft-365",
    name: "Microsoft 365 / Graph",
    group: "Microsoft Office",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Cloud Office connector for Word, Excel, PowerPoint, Outlook, OneDrive, SharePoint, and Teams data.",
    extracts: ["documents", "spreadsheets", "presentations", "email activity", "file sharing", "Teams activity"],
    requiredInputs: ["tenant id", "client id", "client secret", "redirect URL", "Graph scopes"],
    configFields: [
      { key: "tenantId", label: "Tenant ID", type: "text", required: true },
      { key: "clientId", label: "Client ID", type: "text", required: true },
      { key: "clientSecret", label: "Client Secret", type: "password", required: true },
      { key: "redirectUrl", label: "Redirect URL", type: "url", placeholder: "http://localhost:3002/api/data-hub/oauth/microsoft/callback" },
      { key: "scopes", label: "Graph Scopes", type: "textarea", placeholder: "Files.Read.All, Sites.Read.All, Mail.Read, Calendars.Read, User.Read.All" },
    ],
  },
  {
    id: "office-local",
    name: "Local Office / COM",
    group: "Microsoft Office",
    lane: "local",
    status: "PLANNED",
    description: "Local Human Agent runtime connector for offline Word, Excel, PowerPoint, and Outlook activity.",
    extracts: ["file opened", "file saved", "word count change", "slide count change", "Excel sheet/row changes", "PDF export"],
    requiredInputs: ["installed Human Agent runtime", "Windows user permission", "watched folders"],
    configFields: [
      { key: "runtimeDownloadUrl", label: "Runtime Download URL", type: "url" },
      { key: "watchFolders", label: "Watched Folders", type: "textarea", placeholder: "One folder path per line" },
      { key: "heartbeatSeconds", label: "Heartbeat Seconds", type: "number", placeholder: "60" },
    ],
  },
  {
    id: "shared-folder",
    name: "Shared Folder / NAS",
    group: "On-Prem",
    lane: "on-prem",
    status: "READY_FOR_CONFIG",
    description: "On-prem folder scanner for company file servers, NAS folders, and local office folders.",
    extracts: ["file created", "file modified", "file copied", "metadata", "text/tables later"],
    requiredInputs: ["folder path", "read permission", "scan schedule"],
    configFields: [
      { key: "rootPaths", label: "Root Folder Paths", type: "textarea", required: true, placeholder: "\\\\SERVER01\\Finance\n\\\\NAS01\\Projects" },
      { key: "username", label: "Username / Service Account", type: "text" },
      { key: "password", label: "Password", type: "password" },
      { key: "scanSchedule", label: "Scan Schedule", type: "text", placeholder: "manual, hourly, nightly" },
    ],
  },
  {
    id: "exchange-on-prem",
    name: "Exchange On-Prem",
    group: "On-Prem",
    lane: "on-prem",
    status: "READY_FOR_CONFIG",
    description: "On-prem Exchange connector for mail, calendar, attachments, transport logs, or mailbox activity where allowed.",
    extracts: ["emails", "attachments", "calendar events", "mailbox activity", "transport logs"],
    requiredInputs: ["Exchange URL", "auth method", "mailbox scope", "admin permission"],
    configFields: [
      { key: "exchangeUrl", label: "Exchange URL", type: "url", required: true },
      { key: "authMode", label: "Auth Mode", type: "text", placeholder: "EWS, IMAP, SMTP, OAuth" },
      { key: "username", label: "Username", type: "text" },
      { key: "password", label: "Password", type: "password" },
      { key: "mailboxScope", label: "Mailbox Scope", type: "textarea", placeholder: "Mailbox emails or groups" },
    ],
  },
  {
    id: "salesforce",
    name: "Salesforce",
    group: "CRM",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "CRM connector for leads, contacts, accounts, opportunities, tasks, notes, and pipeline activity.",
    extracts: ["leads", "contacts", "customers", "deals", "pipeline stages", "tasks", "notes", "forecasts"],
    requiredInputs: ["connected app client id", "client secret", "instance URL", "OAuth callback"],
    configFields: [
      { key: "instanceUrl", label: "Instance URL", type: "url", required: true },
      { key: "clientId", label: "Client ID", type: "text", required: true },
      { key: "clientSecret", label: "Client Secret", type: "password", required: true },
      { key: "redirectUrl", label: "Redirect URL", type: "url" },
      { key: "apiVersion", label: "API Version", type: "text", placeholder: "v61.0" },
    ],
  },
  {
    id: "hubspot",
    name: "HubSpot",
    group: "CRM",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "HubSpot connector for contacts, companies, deals, tickets, tasks, notes, and owners.",
    extracts: ["contacts", "companies", "deals", "tickets", "tasks", "notes", "owners"],
    requiredInputs: ["private app token or OAuth app", "portal scope", "field mapping"],
    configFields: [
      { key: "accessToken", label: "Private App Token", type: "password", required: true },
      { key: "portalId", label: "Portal ID", type: "text" },
      { key: "fieldMapping", label: "Field Mapping JSON", type: "textarea" },
    ],
  },
  {
    id: "zoho-crm",
    name: "Zoho CRM",
    group: "CRM",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Zoho CRM connector for leads, accounts, contacts, deals, tasks, and notes.",
    extracts: ["leads", "accounts", "contacts", "deals", "tasks", "notes"],
    requiredInputs: ["client id", "client secret", "refresh token", "region"],
    configFields: [
      { key: "region", label: "Region", type: "text", placeholder: "com, eu, in, com.au" },
      { key: "clientId", label: "Client ID", type: "text", required: true },
      { key: "clientSecret", label: "Client Secret", type: "password", required: true },
      { key: "refreshToken", label: "Refresh Token", type: "password", required: true },
    ],
  },
  {
    id: "dynamics-365",
    name: "Microsoft Dynamics 365",
    group: "CRM",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Dynamics connector for accounts, contacts, opportunities, activities, and cases.",
    extracts: ["accounts", "contacts", "opportunities", "activities", "cases"],
    requiredInputs: ["tenant id", "client id", "client secret", "environment URL"],
    configFields: [
      { key: "environmentUrl", label: "Environment URL", type: "url", required: true },
      { key: "tenantId", label: "Tenant ID", type: "text", required: true },
      { key: "clientId", label: "Client ID", type: "text", required: true },
      { key: "clientSecret", label: "Client Secret", type: "password", required: true },
    ],
  },
  {
    id: "generic-crm",
    name: "Generic CRM",
    group: "CRM",
    lane: "hybrid",
    status: "READY_FOR_CONFIG",
    description: "Flexible CRM import connector for HubSpot, Zoho CRM, Microsoft Dynamics, or custom SME CRM exports.",
    extracts: ["CSV imports", "contacts", "deals", "sales activity", "follow-ups", "notes"],
    requiredInputs: ["API base URL or export folder", "auth method", "field mapping"],
    configFields: [
      { key: "apiBaseUrl", label: "API Base URL", type: "url" },
      { key: "apiKey", label: "API Key", type: "password" },
      { key: "exportFolder", label: "Export Folder", type: "text" },
      { key: "fieldMapping", label: "Field Mapping JSON", type: "textarea" },
    ],
  },
  {
    id: "power-bi",
    name: "Power BI",
    group: "Business Intelligence",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "BI connector for publishing or refreshing dashboard-ready datasets and reading workspace status.",
    extracts: ["datasets", "dashboard snapshots", "refresh status", "workspace reports"],
    requiredInputs: ["Microsoft auth", "workspace id", "dataset permissions"],
    configFields: [
      { key: "tenantId", label: "Tenant ID", type: "text", required: true },
      { key: "clientId", label: "Client ID", type: "text", required: true },
      { key: "clientSecret", label: "Client Secret", type: "password", required: true },
      { key: "workspaceId", label: "Workspace ID", type: "text", required: true },
      { key: "datasetId", label: "Dataset ID", type: "text" },
    ],
  },
  {
    id: "tableau",
    name: "Tableau",
    group: "Business Intelligence",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Tableau connector for sites, workbooks, views, extracts, and dashboard snapshots.",
    extracts: ["sites", "workbooks", "views", "extract refreshes", "dashboard snapshots"],
    requiredInputs: ["server URL", "site id", "personal access token"],
    configFields: [
      { key: "serverUrl", label: "Server URL", type: "url", required: true },
      { key: "siteId", label: "Site ID", type: "text" },
      { key: "tokenName", label: "Token Name", type: "text", required: true },
      { key: "tokenSecret", label: "Token Secret", type: "password", required: true },
    ],
  },
  {
    id: "looker-studio",
    name: "Looker Studio / Google Data",
    group: "Business Intelligence",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Google-side BI connector for report metadata, exported datasets, and dashboard-ready tables.",
    extracts: ["reports metadata", "sheet exports", "dashboard-ready tables"],
    requiredInputs: ["service account JSON", "project id", "source ids"],
    configFields: [
      { key: "projectId", label: "Project ID", type: "text" },
      { key: "serviceAccountJson", label: "Service Account JSON", type: "textarea" },
      { key: "sourceIds", label: "Source IDs", type: "textarea" },
    ],
  },
  {
    id: "metabase",
    name: "Metabase",
    group: "Business Intelligence",
    lane: "hybrid",
    status: "READY_FOR_CONFIG",
    description: "Metabase connector for cards, dashboards, questions, and exported query results.",
    extracts: ["dashboards", "cards", "queries", "exports"],
    requiredInputs: ["base URL", "username/password or API key"],
    configFields: [
      { key: "baseUrl", label: "Base URL", type: "url", required: true },
      { key: "username", label: "Username", type: "text" },
      { key: "password", label: "Password", type: "password" },
      { key: "apiKey", label: "API Key", type: "password" },
    ],
  },
  {
    id: "excel-dashboard",
    name: "Excel Dashboard Export",
    group: "Business Intelligence",
    lane: "local",
    status: "PLANNED",
    description: "Local dashboard export path for Excel-ready CSV/XLSX datasets and management packs.",
    extracts: ["CSV exports", "XLSX exports", "charts", "summary tables"],
    requiredInputs: ["output folder", "template workbook later"],
    configFields: [
      { key: "outputFolder", label: "Output Folder", type: "text", required: true },
      { key: "templateWorkbook", label: "Template Workbook Path", type: "text" },
    ],
  },
  {
    id: "google-drive",
    name: "Google Drive",
    group: "Storage",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Google Drive connector for shared drives, folders, Docs, Sheets, Slides, and file metadata.",
    extracts: ["files", "folders", "docs", "sheets", "slides", "sharing metadata"],
    requiredInputs: ["service account or OAuth credentials", "drive ids", "folder ids"],
    configFields: [
      { key: "projectId", label: "Project ID", type: "text" },
      { key: "serviceAccountJson", label: "Service Account JSON", type: "textarea" },
      { key: "driveIds", label: "Drive IDs", type: "textarea" },
      { key: "folderIds", label: "Folder IDs", type: "textarea" },
    ],
  },
  {
    id: "dropbox-business",
    name: "Dropbox Business",
    group: "Storage",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Dropbox connector for team folders, files, sharing activity, and metadata.",
    extracts: ["team folders", "files", "sharing activity", "metadata"],
    requiredInputs: ["app key", "app secret", "refresh token", "team root"],
    configFields: [
      { key: "appKey", label: "App Key", type: "text", required: true },
      { key: "appSecret", label: "App Secret", type: "password", required: true },
      { key: "refreshToken", label: "Refresh Token", type: "password", required: true },
      { key: "teamRoot", label: "Team Root", type: "text" },
    ],
  },
  {
    id: "telegram",
    name: "Telegram Bot",
    group: "Messaging",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Telegram connector for workflow triggers, employee messages, approvals, and outgoing notifications.",
    extracts: ["messages", "commands", "approvals", "notifications"],
    requiredInputs: ["bot token", "allowed chat ids", "webhook URL or polling"],
    configFields: [
      { key: "botToken", label: "Bot Token", type: "password", required: true },
      { key: "allowedChatIds", label: "Allowed Chat IDs", type: "textarea" },
      { key: "webhookUrl", label: "Webhook URL", type: "url" },
    ],
  },
  {
    id: "whatsapp-business",
    name: "WhatsApp Business",
    group: "Messaging",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "WhatsApp Business connector for customer messages, templates, workflow triggers, and notifications.",
    extracts: ["messages", "contacts", "templates", "notifications"],
    requiredInputs: ["phone number id", "business account id", "access token", "verify token"],
    configFields: [
      { key: "phoneNumberId", label: "Phone Number ID", type: "text", required: true },
      { key: "businessAccountId", label: "Business Account ID", type: "text", required: true },
      { key: "accessToken", label: "Access Token", type: "password", required: true },
      { key: "verifyToken", label: "Webhook Verify Token", type: "password" },
    ],
  },
  {
    id: "slack",
    name: "Slack",
    group: "Messaging",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Slack connector for channels, messages, approvals, and workflow notifications.",
    extracts: ["channels", "messages", "users", "notifications"],
    requiredInputs: ["bot token", "signing secret", "workspace/team id"],
    configFields: [
      { key: "botToken", label: "Bot Token", type: "password", required: true },
      { key: "signingSecret", label: "Signing Secret", type: "password" },
      { key: "teamId", label: "Team ID", type: "text" },
    ],
  },
  {
    id: "xero",
    name: "Xero Accounting",
    group: "Accounting",
    lane: "cloud",
    status: "READY_FOR_CONFIG",
    description: "Xero connector for invoices, contacts, accounts, payments, bills, and cashflow records.",
    extracts: ["invoices", "contacts", "accounts", "payments", "bills", "cashflow"],
    requiredInputs: ["client id", "client secret", "tenant id", "refresh token"],
    configFields: [
      { key: "clientId", label: "Client ID", type: "text", required: true },
      { key: "clientSecret", label: "Client Secret", type: "password", required: true },
      { key: "tenantId", label: "Tenant ID", type: "text" },
      { key: "refreshToken", label: "Refresh Token", type: "password" },
    ],
  },
  {
    id: "human-agent-runtime",
    name: "Human Agent Runtime",
    group: "Human Agents",
    lane: "local",
    status: "PLANNED",
    description: "Installed employee-side runtime that reports approved company device, app, file, and work activity.",
    extracts: ["active app", "Office activity", "file activity", "task output", "activity timeline"],
    requiredInputs: ["employee profile", "device enrollment", "company policy"],
    configFields: [
      { key: "enrollmentServerUrl", label: "Enrollment Server URL", type: "url", placeholder: "http://localhost:3002" },
      { key: "enrollmentPolicy", label: "Enrollment Policy", type: "textarea" },
      { key: "allowedEventTypes", label: "Allowed Event Types", type: "textarea", placeholder: "file_activity\noffice_activity\napp_activity" },
    ],
  },
];

function jsxString(value: string) {
  return JSON.stringify(value.replace(/\\/g, "/"));
}

function runCommand(file: string, args: string[], timeoutMs = 20000) {
  return new Promise<{ stdout: string; stderr: string }>((resolvePromise, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout, stderr }));
        return;
      }
      resolvePromise({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

async function pathExists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function findAfterEffectsExe() {
  const envPath = process.env.AFTERFX_EXE || process.env.AFTER_EFFECTS_EXE;
  if (envPath && await pathExists(envPath)) return envPath;
  for (let year = 2028; year >= 2019; year -= 1) {
    const candidate = `C:\\Program Files\\Adobe\\Adobe After Effects ${year}\\Support Files\\AfterFX.exe`;
    if (await pathExists(candidate)) return candidate;
  }
  return "";
}

async function captureAfterEffectsTimelineSnapshot(sessionId: string, humanTaskId: string) {
  const capturedAt = new Date().toISOString();
  const id = randomUUID();
  const snapshotPath = join(os.tmpdir(), `cashgrab_ae_snapshot_${id}.json`);
  const jsxPath = join(os.tmpdir(), `cashgrab_ae_snapshot_${id}.jsx`);
  const afterEffectsExe = await findAfterEffectsExe();
  if (!afterEffectsExe) {
    return { status: "failed", capturedAt, error: "AfterFX.exe was not found.", source: "after_effects_snapshot" };
  }

  const jsx = `
(function () {
  var resultPath = ${jsxString(snapshotPath)};
  function esc(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/\\\\/g, "\\\\\\\\")
      .replace(/"/g, "\\\\\\"")
      .replace(/\\r/g, "\\\\r")
      .replace(/\\n/g, "\\\\n");
  }
  function write(payload) {
    var file = new File(resultPath);
    file.encoding = "UTF-8";
    file.open("w");
    var lines = ["{"];
    var first = true;
    for (var key in payload) {
      if (!payload.hasOwnProperty(key)) continue;
      if (!first) lines.push(",");
      first = false;
      var value = payload[key];
      if (typeof value === "number" || typeof value === "boolean") lines.push("\\n  \\"" + key + "\\": " + value);
      else lines.push("\\n  \\"" + key + "\\": \\"" + esc(value) + "\\"");
    }
    lines.push("\\n}");
    file.write(lines.join(""));
    file.close();
  }
  try {
    var item = app.project && app.project.activeItem;
    if (!(item instanceof CompItem)) throw new Error("No active composition in After Effects.");
    var frameRate = item.frameRate || 0;
    var currentTime = item.time || 0;
    write({
      status: "completed",
      capturedAt: ${JSON.stringify(capturedAt)},
      source: "after_effects_active_comp",
      activeComp: item.name,
      currentTimeSeconds: currentTime,
      frameRate: frameRate,
      currentFrame: frameRate ? Math.round(currentTime * frameRate) : 0,
      durationSeconds: item.duration || 0,
      displayStartTimeSeconds: item.displayStartTime || 0
    });
  } catch (error) {
    write({
      status: "failed",
      capturedAt: ${JSON.stringify(capturedAt)},
      source: "after_effects_active_comp",
      error: error.toString()
    });
  }
})();
`;

  try {
    await writeFile(jsxPath, jsx, "utf-8");
    const psCommand = `$p = Start-Process -FilePath ${JSON.stringify(afterEffectsExe)} -ArgumentList @('-r', ${JSON.stringify(jsxPath)}) -WorkingDirectory ${JSON.stringify(resolve(afterEffectsExe, ".."))} -PassThru; $p.Id`;
    await runCommand("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psCommand], 20000);
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (await pathExists(snapshotPath)) {
        const parsed = JSON.parse(await readFile(snapshotPath, "utf-8"));
        await logSessionEvent(sessionId, "FOOTBMAC_AE_TIMELINE_SNAPSHOT_CAPTURED", {
          humanTaskId,
          status: parsed.status,
          activeComp: parsed.activeComp ?? null,
          currentTimeSeconds: parsed.currentTimeSeconds ?? null,
          currentFrame: parsed.currentFrame ?? null,
          error: parsed.error ?? null,
        });
        return parsed;
      }
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 250));
    }
    const failed = { status: "failed", capturedAt, source: "after_effects_active_comp", error: "Timed out waiting for AE timeline snapshot." };
    await logSessionEvent(sessionId, "FOOTBMAC_AE_TIMELINE_SNAPSHOT_CAPTURED", { humanTaskId, ...failed });
    return failed;
  } catch (error: any) {
    const failed = { status: "failed", capturedAt, source: "after_effects_active_comp", error: error?.message ?? String(error) };
    await logSessionEvent(sessionId, "FOOTBMAC_AE_TIMELINE_SNAPSHOT_CAPTURED", { humanTaskId, ...failed });
    return failed;
  } finally {
    await Promise.all([
      unlink(snapshotPath).catch(() => undefined),
      unlink(jsxPath).catch(() => undefined),
    ]);
  }
}

const retiredConnectorIds = new Set(["quickbooks"]);

function dataRoot() {
  return resolve(process.env.BOARDROOM_DATA_DIR || join(process.cwd(), "boardroom-data"));
}

const organizationTypes = ["HOLDING_COMPANY", "COMPANY", "UNIT", "TEAM"];
const deviceKinds = new Set(["WINDOWS_PC", "MAC", "IOS", "ANDROID", "LINUX", "OTHER"]);
const osFamilies = new Set(["WINDOWS", "MACOS", "IOS", "ANDROID", "LINUX", "OTHER"]);
const connectionModes = new Set(["LOCAL_RUNTIME", "MOBILE_RUNTIME", "MDM", "MICROSOFT_365", "GOOGLE_WORKSPACE", "WEBHOOK", "MANUAL"]);
const fileSourceTypes = new Set(["LOCAL_FOLDER", "SHARED_FOLDER", "NAS", "SHAREPOINT_SYNC", "ONEDRIVE_SYNC", "DROPBOX_SYNC", "GOOGLE_DRIVE_SYNC", "OTHER"]);
const fileScanModes = new Set(["MANUAL", "SCHEDULED_LATER", "WATCH_LATER"]);
const textExtensions = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html", ".css", ".js", ".ts", ".log"]);

function connectorsFile() {
  return join(dataRoot(), "config", "connectors.json");
}

async function exists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function normalizeOrganizationPath(value: any) {
  if (value === undefined || value === null) return "";
  return String(value)
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" / ");
}

function organizationTypeForDepth(depth: number) {
  return organizationTypes[Math.min(depth, organizationTypes.length - 1)] ?? "UNIT";
}

async function ensureOrganizationUnitPath(pathValue: any) {
  const path = normalizeOrganizationPath(pathValue);
  if (!path) return null;

  const parts = path.split(" / ");
  let parentId: string | null = null;
  let currentPath = "";
  let unit: any = null;

  for (let index = 0; index < parts.length; index += 1) {
    const name = parts[index];
    currentPath = currentPath ? currentPath + " / " + name : name;
    unit = await prisma.organizationUnit.upsert({
      where: { path: currentPath },
      update: { name, type: organizationTypeForDepth(index), parentId },
      create: { name, type: organizationTypeForDepth(index), path: currentPath, parentId },
    });
    parentId = unit.id;
  }

  return unit?.id ?? null;
}

function localDeviceIdentity() {
  const userInfo = os.userInfo();
  const hostname = os.hostname() || "local-pc";
  const windowsUser = process.env.USERNAME || userInfo.username || "local-user";
  return {
    hostname,
    windowsUser,
    platform: `${os.type()} ${os.release()}`,
    deviceKind: "WINDOWS_PC",
    osFamily: "WINDOWS",
    connectionMode: "LOCAL_RUNTIME",
    capabilities: ["file_activity", "office_local_later", "app_activity_later"],
    deviceName: `${hostname} / ${windowsUser}`,
    displayName: process.env.BOARDROOM_LOCAL_HUMAN_NAME || windowsUser,
  };
}

function normalizeChoice(value: any, allowed: Set<string>, fallback: string) {
  const normalized = String(value || fallback).trim().toUpperCase();
  return allowed.has(normalized) ? normalized : fallback;
}

function mobileCapabilities(kind: string) {
  if (kind === "IOS" || kind === "ANDROID") {
    return ["mobile_app_activity_later", "file_activity_later", "location_policy_later", "notification_bridge_later"];
  }
  if (kind === "MAC") return ["file_activity", "office_local_later", "app_activity_later"];
  if (kind === "LINUX") return ["file_activity", "app_activity_later"];
  return ["file_activity", "office_local_later", "app_activity_later"];
}

async function ensureDataHub() {
  const root = dataRoot();
  await Promise.all(folders.map(folder => mkdir(join(root, folder), { recursive: true })));
  if (!(await exists(connectorsFile()))) {
    await writeFile(connectorsFile(), JSON.stringify(defaultConnectors, null, 2), "utf8");
  }
  return root;
}

async function readConnectors() {
  await ensureDataHub();
  const text = await readFile(connectorsFile(), "utf8");
  const existing = (JSON.parse(text) as DataHubConnector[]).filter((connector) => !retiredConnectorIds.has(connector.id));
  const byId = new Map(existing.map((connector) => [connector.id, connector]));
  let changed = false;
  const merged = defaultConnectors.map((template) => {
    const current = byId.get(template.id);
    if (!current) {
      changed = true;
      return { ...template, config: template.config || {} };
    }
    const next = {
      ...template,
      ...current,
      configFields: template.configFields || current.configFields || [],
      requiredInputs: template.requiredInputs || current.requiredInputs || [],
      extracts: template.extracts || current.extracts || [],
      config: current.config || {},
    };
    if (!current.configFields || current.configFields.length !== (template.configFields || []).length) changed = true;
    return next;
  });

  for (const connector of existing) {
    if (!retiredConnectorIds.has(connector.id) && !defaultConnectors.some((template) => template.id === connector.id)) merged.push({ ...connector, config: connector.config || {} });
  }

  if (changed || merged.length !== existing.length) await writeConnectors(merged);
  return merged;
}

async function writeConnectors(connectors: DataHubConnector[]) {
  await ensureDataHub();
  await writeFile(connectorsFile(), JSON.stringify(connectors, null, 2), "utf8");
}

async function folderSnapshot() {
  const root = await ensureDataHub();
  const top = await readdir(root, { withFileTypes: true });
  const items = [];
  for (const entry of top) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const children = await readdir(dir).catch(() => []);
    items.push({ name: entry.name, path: dir, childCount: children.length });
  }
  return { root, items };
}

async function writeSyncLog(connector: DataHubConnector, action: "test" | "sync") {
  const root = await ensureDataHub();
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const folder = join(root, "audit", "connector-syncs", day);
  await mkdir(folder, { recursive: true });
  const file = join(folder, `${now.toISOString().replace(/[:.]/g, "-")}_${connector.id}_${action}.json`);
  const missing = (connector.configFields || [])
    .filter((field) => field.required && !connector.config?.[field.key])
    .map((field) => field.label);
  const payload = {
    connectorId: connector.id,
    connectorName: connector.name,
    action,
    status: missing.length ? "MISSING_REQUIRED_FIELDS" : "CONFIG_RECEIVED",
    missingRequiredFields: missing,
    message: missing.length
      ? `Missing required connector fields: ${missing.join(", ")}.`
      : "Connector configuration has been received and stored. Live connection can execute once credentials and the provider handler are enabled.",
    timestamp: now.toISOString(),
  };
  await writeFile(file, JSON.stringify(payload, null, 2), "utf8");
  const connectorProfile = await upsertConnectorProfileFromTemplate(connector);
  await prisma.connectorSyncJob.create({
    data: {
      connectorId: connectorProfile.id,
      status: payload.status,
      jobType: action === "test" ? "CONFIG_TEST" : "MANUAL_SYNC",
      startedAt: now,
      completedAt: new Date(),
      summary: { ...payload, logFile: file },
      errorMessage: missing.length ? payload.message : null,
    },
  });
  return { ...payload, logFile: file };
}

async function writeConnectorAuditLog(connector: DataHubConnector, action: "test" | "sync", payload: Record<string, any>) {
  const root = await ensureDataHub();
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const folder = join(root, "audit", "connector-syncs", day);
  await mkdir(folder, { recursive: true });
  const file = join(folder, `${now.toISOString().replace(/[:.]/g, "-")}_${connector.id}_${action}.json`);
  const logPayload: any = {
    connectorId: connector.id,
    connectorName: connector.name,
    action,
    timestamp: now.toISOString(),
    ...payload,
  };
  await writeFile(file, JSON.stringify(logPayload, null, 2), "utf8");
  const connectorProfile = await upsertConnectorProfileFromTemplate(connector);
  await prisma.connectorSyncJob.create({
    data: {
      connectorId: connectorProfile.id,
      status: String(logPayload.status || "UNKNOWN"),
      jobType: action === "test" ? "CONFIG_TEST" : "MANUAL_SYNC",
      startedAt: now,
      completedAt: new Date(),
      summary: { ...logPayload, logFile: file },
      errorMessage: logPayload.status === "CONNECTED" ? null : String(logPayload.message || "Connector test failed."),
    },
  });
  return { ...logPayload, logFile: file };
}

async function testSlackConnector(connector: DataHubConnector) {
  const token = String(connector.config?.botToken || "").trim();
  if (!token) {
    return writeConnectorAuditLog(connector, "test", {
      status: "MISSING_REQUIRED_FIELDS",
      missingRequiredFields: ["Bot Token"],
      message: "Missing required connector fields: Bot Token.",
    });
  }

  try {
    const response = await fetch("https://slack.com/api/auth.test", {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    });
    const data = await response.json() as any;
    if (!response.ok || !data.ok) {
      return writeConnectorAuditLog(connector, "test", {
        status: "NEEDS_ATTENTION",
        message: `Slack connection failed: ${data?.error || response.statusText}.`,
        providerResponse: {
          ok: Boolean(data?.ok),
          error: data?.error || response.statusText,
        },
      });
    }
    return writeConnectorAuditLog(connector, "test", {
      status: "CONNECTED",
      message: `Slack connected successfully to ${data.team || "workspace"} as ${data.user || "bot"}.`,
      providerResponse: {
        ok: true,
        team: data.team,
        teamId: data.team_id,
        user: data.user,
        userId: data.user_id,
        botId: data.bot_id,
        url: data.url,
      },
    });
  } catch (error: any) {
    return writeConnectorAuditLog(connector, "test", {
      status: "NEEDS_ATTENTION",
      message: `Slack connection failed: ${error.message || "Unable to reach Slack."}`,
    });
  }
}

function missingRequiredFields(connector: DataHubConnector) {
  return (connector.configFields || [])
    .filter((field) => field.required && !String(connector.config?.[field.key] || "").trim())
    .map((field) => field.label);
}

async function requestOAuthToken(url: string, params: Record<string, string>) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const data = await response.json().catch(() => ({})) as any;
  return { response, data };
}

function providerError(data: any, fallback: string) {
  const detail = data?.error_description || data?.error?.message || data?.message || data?.error;
  return String(detail || fallback);
}

async function testMicrosoft365Connector(connector: DataHubConnector) {
  const missing = missingRequiredFields(connector);
  if (missing.length) {
    return writeConnectorAuditLog(connector, "test", {
      status: "MISSING_REQUIRED_FIELDS",
      missingRequiredFields: missing,
      message: `Missing required connector fields: ${missing.join(", ")}.`,
    });
  }

  const tenantId = String(connector.config?.tenantId || "").trim();
  const clientId = String(connector.config?.clientId || "").trim();
  const clientSecret = String(connector.config?.clientSecret || "").trim();
  const tokenResult = await requestOAuthToken(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "client_credentials",
    scope: "https://graph.microsoft.com/.default",
  });
  if (!tokenResult.response.ok || !tokenResult.data?.access_token) {
    return writeConnectorAuditLog(connector, "test", {
      status: "NEEDS_ATTENTION",
      message: `Microsoft 365 token request failed: ${providerError(tokenResult.data, tokenResult.response.statusText)}.`,
      providerResponse: { error: tokenResult.data?.error, status: tokenResult.response.status },
    });
  }

  const graphResponse = await fetch("https://graph.microsoft.com/v1.0/organization?$select=id,displayName", {
    headers: { Authorization: `Bearer ${tokenResult.data.access_token}` },
  });
  const graphData = await graphResponse.json().catch(() => ({})) as any;
  if (!graphResponse.ok) {
    return writeConnectorAuditLog(connector, "test", {
      status: "AUTHENTICATED_NEEDS_PERMISSION",
      message: `Microsoft 365 authenticated, but Graph organization read failed: ${providerError(graphData, graphResponse.statusText)}.`,
      providerResponse: { status: graphResponse.status, error: graphData?.error },
    });
  }

  const organization = Array.isArray(graphData?.value) ? graphData.value[0] : graphData;
  return writeConnectorAuditLog(connector, "test", {
    status: "CONNECTED",
    message: `Microsoft 365 connected successfully${organization?.displayName ? ` to ${organization.displayName}` : ""}.`,
    providerResponse: {
      tenantId,
      organizationId: organization?.id,
      organizationName: organization?.displayName,
    },
  });
}

async function testPowerBiConnector(connector: DataHubConnector) {
  const missing = missingRequiredFields(connector);
  if (missing.length) {
    return writeConnectorAuditLog(connector, "test", {
      status: "MISSING_REQUIRED_FIELDS",
      missingRequiredFields: missing,
      message: `Missing required connector fields: ${missing.join(", ")}.`,
    });
  }

  const tenantId = String(connector.config?.tenantId || "").trim();
  const clientId = String(connector.config?.clientId || "").trim();
  const clientSecret = String(connector.config?.clientSecret || "").trim();
  const workspaceId = String(connector.config?.workspaceId || "").trim();
  const tokenResult = await requestOAuthToken(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "client_credentials",
    scope: "https://analysis.windows.net/powerbi/api/.default",
  });
  if (!tokenResult.response.ok || !tokenResult.data?.access_token) {
    return writeConnectorAuditLog(connector, "test", {
      status: "NEEDS_ATTENTION",
      message: `Power BI token request failed: ${providerError(tokenResult.data, tokenResult.response.statusText)}.`,
      providerResponse: { error: tokenResult.data?.error, status: tokenResult.response.status },
    });
  }

  const workspaceResponse = await fetch(`https://api.powerbi.com/v1.0/myorg/groups/${encodeURIComponent(workspaceId)}`, {
    headers: { Authorization: `Bearer ${tokenResult.data.access_token}` },
  });
  const workspaceData = await workspaceResponse.json().catch(() => ({})) as any;
  if (!workspaceResponse.ok) {
    return writeConnectorAuditLog(connector, "test", {
      status: "AUTHENTICATED_NEEDS_PERMISSION",
      message: `Power BI authenticated, but workspace read failed: ${providerError(workspaceData, workspaceResponse.statusText)}.`,
      providerResponse: { status: workspaceResponse.status, error: workspaceData?.error },
    });
  }

  return writeConnectorAuditLog(connector, "test", {
    status: "CONNECTED",
    message: `Power BI connected successfully to workspace ${workspaceData?.name || workspaceId}.`,
    providerResponse: {
      workspaceId,
      workspaceName: workspaceData?.name,
      datasetId: connector.config?.datasetId || null,
    },
  });
}

async function testSalesforceConnector(connector: DataHubConnector) {
  const missing = missingRequiredFields(connector);
  if (missing.length) {
    return writeConnectorAuditLog(connector, "test", {
      status: "MISSING_REQUIRED_FIELDS",
      missingRequiredFields: missing,
      message: `Missing required connector fields: ${missing.join(", ")}.`,
    });
  }

  const instanceUrl = String(connector.config?.instanceUrl || "").trim().replace(/\/+$/, "");
  const clientId = String(connector.config?.clientId || "").trim();
  const clientSecret = String(connector.config?.clientSecret || "").trim();
  const apiVersion = String(connector.config?.apiVersion || "v61.0").trim() || "v61.0";
  const tokenResult = await requestOAuthToken(`${instanceUrl}/services/oauth2/token`, {
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
  });
  if (!tokenResult.response.ok || !tokenResult.data?.access_token) {
    return writeConnectorAuditLog(connector, "test", {
      status: "NEEDS_ATTENTION",
      message: `Salesforce token request failed: ${providerError(tokenResult.data, tokenResult.response.statusText)}.`,
      providerResponse: { error: tokenResult.data?.error, status: tokenResult.response.status },
    });
  }

  const apiBase = String(tokenResult.data.instance_url || instanceUrl).replace(/\/+$/, "");
  const limitsResponse = await fetch(`${apiBase}/services/data/${apiVersion}/limits`, {
    headers: { Authorization: `Bearer ${tokenResult.data.access_token}` },
  });
  const limitsData = await limitsResponse.json().catch(() => ({})) as any;
  if (!limitsResponse.ok) {
    return writeConnectorAuditLog(connector, "test", {
      status: "AUTHENTICATED_NEEDS_PERMISSION",
      message: `Salesforce authenticated, but API limits read failed: ${providerError(limitsData, limitsResponse.statusText)}.`,
      providerResponse: { status: limitsResponse.status, error: limitsData?.error },
    });
  }

  return writeConnectorAuditLog(connector, "test", {
    status: "CONNECTED",
    message: "Salesforce connected successfully and API limits were readable.",
    providerResponse: {
      instanceUrl: apiBase,
      apiVersion,
      dailyApiRequests: limitsData?.DailyApiRequests || null,
    },
  });
}

async function upsertConnectorProfileFromTemplate(connector: DataHubConnector) {
  const payload = JSON.parse(JSON.stringify({
    connectorTemplateId: connector.id,
    name: connector.name,
    group: connector.group,
    lane: connector.lane,
    extracts: connector.extracts || [],
    requiredInputs: connector.requiredInputs || [],
    configFields: connector.configFields || [],
    config: connector.config || {},
    notes: connector.notes || "",
  }));
  const existing = await prisma.connectorProfile.findFirst({ where: { connectorType: connector.id } });
  if (existing) {
    return prisma.connectorProfile.update({
      where: { id: existing.id },
      data: {
        label: connector.name,
        status: connector.status,
        config: payload,
      },
    });
  }
  return prisma.connectorProfile.create({
    data: {
      label: connector.name,
      connectorType: connector.id,
      status: connector.status,
      config: payload,
    },
  });
}

function normalizeFileSourcePath(pathValue: any) {
  const raw = String(pathValue || "").trim();
  if (!raw) throw new Error("Folder path is required.");
  return resolve(raw);
}

function parsePositiveLimit(value: any, fallback: number, max: number) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

async function scanFolderTree(rootPath: string, maxDepth: number, maxFiles: number) {
  const startedAt = new Date();
  const rootStats = await stat(rootPath);
  if (!rootStats.isDirectory()) throw new Error("Folder path must point to a directory.");

  const items: any[] = [];
  const errors: { path: string; message: string }[] = [];
  let visitedFolders = 0;
  let truncated = false;

  async function walk(folderPath: string, depth: number) {
    if (items.length >= maxFiles) {
      truncated = true;
      return;
    }
    visitedFolders += 1;
    let entries: any[] = [];
    try {
      entries = await readdir(folderPath, { withFileTypes: true });
    } catch (error: any) {
      errors.push({ path: folderPath, message: error.message || "Unable to read folder." });
      return;
    }

    for (const entry of entries) {
      if (items.length >= maxFiles) {
        truncated = true;
        return;
      }
      const absolutePath = join(folderPath, entry.name);
      let entryStats: any;
      try {
        entryStats = await stat(absolutePath);
      } catch (error: any) {
        errors.push({ path: absolutePath, message: error.message || "Unable to inspect item." });
        continue;
      }

      const isDirectory = entryStats.isDirectory();
      const relativePath = relative(rootPath, absolutePath) || entry.name;
      items.push({
        absolutePath,
        relativePath,
        name: basename(absolutePath),
        extension: isDirectory ? "" : extname(absolutePath).toLowerCase(),
        itemType: isDirectory ? "FOLDER" : "FILE",
        sizeBytes: isDirectory ? null : BigInt(entryStats.size || 0),
        modifiedAt: entryStats.mtime || null,
        createdAtFs: entryStats.birthtime || null,
        metadata: {
          depth,
          source: "FILE_SOURCE_SCAN",
        },
      });

      if (isDirectory && depth < maxDepth) await walk(absolutePath, depth + 1);
    }
  }

  await walk(rootPath, 0);
  return {
    items,
    summary: {
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      rootPath,
      maxDepth,
      maxFiles,
      discovered: items.length,
      foldersVisited: visitedFolders,
      errors,
      truncated,
    },
  };
}

function matchMappingRule(rule: any, text: string) {
  const pattern = String(rule.pattern || "");
  const haystack = text.toLowerCase();
  const needle = pattern.toLowerCase();
  if (!pattern) return false;
  if (rule.matchType === "STARTS_WITH") return haystack.startsWith(needle);
  if (rule.matchType === "ENDS_WITH") return haystack.endsWith(needle);
  if (rule.matchType === "EQUALS") return haystack === needle;
  if (rule.matchType === "REGEX") {
    try {
      return new RegExp(pattern, "i").test(text);
    } catch {
      return false;
    }
  }
  return haystack.includes(needle);
}

async function mappingForPath(pathText: string) {
  const rules = await prisma.mappingRule.findMany({ where: { isActive: true }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] });
  return rules.find((rule) => matchMappingRule(rule, pathText)) || null;
}

function inferRecordType(extension: string, itemType: string) {
  if (itemType === "FOLDER") return "FOLDER";
  if ([".doc", ".docx", ".rtf"].includes(extension)) return "DOCUMENT";
  if ([".xls", ".xlsx", ".csv", ".tsv"].includes(extension)) return "SPREADSHEET";
  if ([".ppt", ".pptx"].includes(extension)) return "PRESENTATION";
  if (extension === ".pdf") return "PDF";
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(extension)) return "IMAGE";
  if ([".mp4", ".mov", ".avi", ".mkv"].includes(extension)) return "VIDEO";
  if ([".mp3", ".wav", ".m4a", ".flac"].includes(extension)) return "AUDIO";
  return "FILE";
}

async function readTextPreview(filePath: string, extension: string) {
  if (!textExtensions.has(extension)) return null;
  try {
    const text = await readFile(filePath, "utf8");
    return text.slice(0, 20_000);
  } catch {
    return null;
  }
}

function dayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

async function writeReadableTrail(input: { trailType: string; title: string; summary?: string; projectKey?: string | null; humanAgentId?: string | null; agentId?: string | null; sessionId?: string | null; payload?: any }) {
  return prisma.auditTrailEntry.create({
    data: {
      dayKey: dayKey(),
      trailType: input.trailType,
      title: input.title,
      summary: input.summary || "",
      projectKey: input.projectKey || null,
      humanAgentId: input.humanAgentId || null,
      agentId: input.agentId || null,
      sessionId: input.sessionId || null,
      payload: input.payload || null,
    },
  });
}

async function performFileSourceScan(fileSourceId: string, options: any = {}) {
  const source = await prisma.fileSource.findUnique({ where: { id: fileSourceId } });
  if (!source) throw new Error("File source not found.");

  const maxDepth = parsePositiveLimit(options.maxDepth, source.maxDepth, 20);
  const maxFiles = parsePositiveLimit(options.maxFiles, source.maxFiles, 100000);
  const scan = await scanFolderTree(source.rootPath, maxDepth, maxFiles);

  for (const item of scan.items) {
    await prisma.fileInventoryItem.upsert({
      where: { fileSourceId_absolutePath: { fileSourceId: source.id, absolutePath: item.absolutePath } },
      update: {
        relativePath: item.relativePath,
        name: item.name,
        extension: item.extension,
        itemType: item.itemType,
        sizeBytes: item.sizeBytes,
        modifiedAt: item.modifiedAt,
        createdAtFs: item.createdAtFs,
        metadata: item.metadata,
        lastSeenAt: new Date(),
      },
      create: {
        fileSourceId: source.id,
        absolutePath: item.absolutePath,
        relativePath: item.relativePath,
        name: item.name,
        extension: item.extension,
        itemType: item.itemType,
        sizeBytes: item.sizeBytes,
        modifiedAt: item.modifiedAt,
        createdAtFs: item.createdAtFs,
        metadata: item.metadata,
      },
    });
  }

  const updated = await prisma.fileSource.update({
    where: { id: source.id },
    data: {
      lastScanAt: new Date(),
      lastScanSummary: scan.summary,
      status: scan.summary.errors.length ? "NEEDS_REVIEW" : "READY",
    },
    include: { organizationUnit: true, humanAgent: true, _count: { select: { inventoryItems: true } } },
  });

  const root = await ensureDataHub();
  const auditFolder = join(root, "audit", "connector-syncs", dayKey());
  await mkdir(auditFolder, { recursive: true });
  await writeFile(
    join(auditFolder, `${new Date().toISOString().replace(/[:.]/g, "-")}_file-source_${source.id}_scan.json`),
    JSON.stringify({ fileSourceId: source.id, label: source.label, summary: scan.summary }, null, 2),
    "utf8",
  );

  return { fileSource: updated, summary: scan.summary };
}

async function performFileSourceExtract(fileSourceId: string) {
  const job = await prisma.extractionJob.create({
    data: { sourceType: "FILE_SOURCE", sourceId: fileSourceId, fileSourceId, status: "RUNNING", startedAt: new Date() },
  });

  try {
    const source = await prisma.fileSource.findUnique({ where: { id: fileSourceId }, include: { inventoryItems: true } });
    if (!source) throw new Error("File source not found.");

    let count = 0;
    for (const item of source.inventoryItems) {
      const mapping = await mappingForPath(item.absolutePath);
      const recordType = mapping?.recordType || inferRecordType(item.extension, item.itemType);
      const contentText = item.itemType === "FILE" ? await readTextPreview(item.absolutePath, item.extension) : null;
      const summaryParts = [
        item.itemType,
        item.extension || "no extension",
        item.sizeBytes !== null && item.sizeBytes !== undefined ? `${item.sizeBytes.toString()} bytes` : "",
      ].filter(Boolean);

      await prisma.cleanRecord.upsert({
        where: { sourceType_sourceId: { sourceType: "FILE_INVENTORY_ITEM", sourceId: item.id } },
        update: {
          recordType,
          title: item.name,
          summary: summaryParts.join(" / "),
          contentText,
          structuredData: {
            absolutePath: item.absolutePath,
            relativePath: item.relativePath,
            extension: item.extension,
            itemType: item.itemType,
            modifiedAt: item.modifiedAt ? item.modifiedAt.toISOString() : null,
            fileSourceId: source.id,
            fileSourceLabel: source.label,
          },
          sourcePath: item.absolutePath,
          organizationUnitId: mapping?.organizationUnitId || source.organizationUnitId || null,
          humanAgentId: mapping?.humanAgentId || source.humanAgentId || null,
          projectKey: mapping?.projectKey || source.projectKey || null,
          fileInventoryItemId: item.id,
          confidence: mapping ? 0.9 : 0.6,
          status: "ACTIVE",
        },
        create: {
          recordType,
          title: item.name,
          summary: summaryParts.join(" / "),
          contentText,
          structuredData: {
            absolutePath: item.absolutePath,
            relativePath: item.relativePath,
            extension: item.extension,
            itemType: item.itemType,
            modifiedAt: item.modifiedAt ? item.modifiedAt.toISOString() : null,
            fileSourceId: source.id,
            fileSourceLabel: source.label,
          },
          sourceType: "FILE_INVENTORY_ITEM",
          sourceId: item.id,
          sourcePath: item.absolutePath,
          organizationUnitId: mapping?.organizationUnitId || source.organizationUnitId || null,
          humanAgentId: mapping?.humanAgentId || source.humanAgentId || null,
          projectKey: mapping?.projectKey || source.projectKey || null,
          fileInventoryItemId: item.id,
          confidence: mapping ? 0.9 : 0.6,
        },
      });
      count += 1;
    }

    const summary = { extracted: count, fileSourceId: source.id, fileSourceLabel: source.label };
    const updatedJob = await prisma.extractionJob.update({ where: { id: job.id }, data: { status: "COMPLETED", completedAt: new Date(), recordCount: count, summary } });
    await writeReadableTrail({ trailType: "EXTRACTION", title: `Extracted ${count} clean records`, summary: `File source: ${source.label}`, projectKey: source.projectKey, humanAgentId: source.humanAgentId, payload: summary });
    return { job: updatedJob, summary };
  } catch (error: any) {
    await prisma.extractionJob.update({ where: { id: job.id }, data: { status: "FAILED", completedAt: new Date(), errorMessage: error.message || "Extraction failed." } }).catch(() => null);
    throw error;
  }
}

export async function runDueDataHubSchedules() {
  const now = new Date();
  const schedules = await prisma.syncSchedule.findMany({
    where: { isEnabled: true, nextRunAt: { lte: now } },
    take: 10,
    orderBy: { nextRunAt: "asc" },
  });

  for (const schedule of schedules) {
    try {
      if (schedule.targetType === "FILE_SOURCE" && schedule.action === "SCAN") {
        await performFileSourceScan(schedule.targetId);
      } else if (schedule.targetType === "FILE_SOURCE" && schedule.action === "EXTRACT") {
        await performFileSourceExtract(schedule.targetId);
      }
      await prisma.syncSchedule.update({
        where: { id: schedule.id },
        data: {
          lastRunAt: now,
          lastStatus: "COMPLETED",
          nextRunAt: new Date(Date.now() + schedule.intervalMinutes * 60_000),
        },
      });
    } catch (error: any) {
      await prisma.syncSchedule.update({
        where: { id: schedule.id },
        data: {
          lastRunAt: now,
          lastStatus: `FAILED: ${error.message || "unknown error"}`.slice(0, 500),
          nextRunAt: new Date(Date.now() + schedule.intervalMinutes * 60_000),
        },
      }).catch(() => null);
    }
  }
}

dataHubRouter.get("/overview", async (_req, res) => {
  const [folders, connectors, humanAgentCount, humanDeviceCount, fileSourceCount, cleanRecordCount, openTaskCount, artifactCount] = await Promise.all([
    folderSnapshot(),
    readConnectors(),
    prisma.humanAgent.count(),
    prisma.humanDevice.count(),
    prisma.fileSource.count(),
    prisma.cleanRecord.count(),
    prisma.humanTask.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } }),
    prisma.businessArtifact.count(),
  ]);
  res.json({
    folders,
    connectorSummary: {
      total: connectors.length,
      configured: connectors.filter(connector => connector.status === "CONFIGURED").length,
      readyForConfig: connectors.filter(connector => connector.status === "READY_FOR_CONFIG").length,
      planned: connectors.filter(connector => connector.status === "PLANNED").length,
    },
    retention: {
      rawTechnicalLogs: "30-90 days",
      dailyReadableTrails: "1 year",
      weeklyMonthlySummaries: "permanent",
      finalDeliverables: "permanent",
      tempExtractionFiles: "7 days",
      failedImportQuarantine: "14 days",
    },
    humanAgents: {
      total: humanAgentCount,
      devices: humanDeviceCount,
    },
    fileSources: {
      total: fileSourceCount,
    },
    cleanRecords: {
      total: cleanRecordCount,
      openTasks: openTaskCount,
      artifacts: artifactCount,
    },
  });
});

dataHubRouter.post("/bootstrap", async (_req, res) => {
  const folders = await folderSnapshot();
  res.json({ ok: true, folders });
});

dataHubRouter.get("/connectors", async (_req, res) => {
  res.json({ connectors: await readConnectors() });
});

dataHubRouter.patch("/connectors/:id", async (req, res) => {
  const connectors = await readConnectors();
  const index = connectors.findIndex(connector => connector.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: "Connector not found." });
  const incoming = req.body ?? {};
  connectors[index] = {
    ...connectors[index],
    status: incoming.status && ["PLANNED", "READY_FOR_CONFIG", "CONFIGURED", "NEEDS_ATTENTION"].includes(incoming.status)
      ? incoming.status
      : connectors[index].status,
    notes: typeof incoming.notes === "string" ? incoming.notes : connectors[index].notes,
    config: incoming.config && typeof incoming.config === "object" && !Array.isArray(incoming.config)
      ? incoming.config
      : connectors[index].config || {},
    updatedAt: new Date().toISOString(),
  };
  await writeConnectors(connectors);
  const connectorProfile = await upsertConnectorProfileFromTemplate(connectors[index]);
  res.json({ connector: connectors[index], connectorProfile });
});

dataHubRouter.post("/connectors/:id/test", async (req, res) => {
  const connector = (await readConnectors()).find(item => item.id === req.params.id);
  if (!connector) return res.status(404).json({ error: "Connector not found." });
  if (connector.id === "slack") return res.json(await testSlackConnector(connector));
  if (connector.id === "microsoft-365") return res.json(await testMicrosoft365Connector(connector));
  if (connector.id === "power-bi") return res.json(await testPowerBiConnector(connector));
  if (connector.id === "salesforce") return res.json(await testSalesforceConnector(connector));
  res.json(await writeSyncLog(connector, "test"));
});

dataHubRouter.post("/connectors/:id/sync", async (req, res) => {
  const connector = (await readConnectors()).find(item => item.id === req.params.id);
  if (!connector) return res.status(404).json({ error: "Connector not found." });
  res.json(await writeSyncLog(connector, "sync"));
});

dataHubRouter.get("/human-agents", async (_req, res) => {
  const humans = await prisma.humanAgent.findMany({
    include: { organizationUnit: true, devices: { orderBy: { updatedAt: "desc" } } },
    orderBy: { updatedAt: "desc" },
  });
  res.json({ humanAgents: humans });
});

dataHubRouter.post("/human-agents", async (req, res) => {
  try {
    const body = req.body ?? {};
    const displayName = String(body.displayName || "").trim();
    if (!displayName) return res.status(400).json({ error: "Human agent name is required." });
    const organizationUnitId = await ensureOrganizationUnitPath(body.organizationPath);
    const humanAgent = await prisma.humanAgent.create({
      data: {
        displayName,
        email: body.email ? String(body.email).trim() : null,
        phone: body.phone ? String(body.phone).trim() : null,
        roleTitle: body.roleTitle ? String(body.roleTitle).trim() : null,
        organizationUnitId,
      },
      include: { organizationUnit: true, devices: true },
    });
    res.status(201).json({ humanAgent });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create human agent." });
  }
});

dataHubRouter.post("/human-agents/local-device", async (req, res) => {
  try {
    const identity = localDeviceIdentity();
    const body = req.body ?? {};
    const existingDevice = await prisma.humanDevice.findUnique({
      where: { hostname_windowsUser: { hostname: identity.hostname, windowsUser: identity.windowsUser } },
      include: { humanAgent: { include: { organizationUnit: true } } },
    });

    if (existingDevice) {
      const device = await prisma.humanDevice.update({
        where: { id: existingDevice.id },
        data: {
          lastSeenAt: new Date(),
          status: "ENROLLED",
          deviceKind: identity.deviceKind,
          osFamily: identity.osFamily,
          connectionMode: identity.connectionMode,
          capabilities: identity.capabilities,
        },
        include: { humanAgent: { include: { organizationUnit: true } } },
      });
      return res.json({ humanAgent: device.humanAgent, device, created: false });
    }

    const organizationUnitId = await ensureOrganizationUnitPath(body.organizationPath);
    const humanAgent = await prisma.humanAgent.create({
      data: {
        displayName: String(body.displayName || identity.displayName).trim(),
        email: body.email ? String(body.email).trim() : null,
        roleTitle: body.roleTitle ? String(body.roleTitle).trim() : "Local Operator",
        organizationUnitId,
      },
    });

    const device = await prisma.humanDevice.create({
      data: {
        humanAgentId: humanAgent.id,
        deviceName: String(body.deviceName || identity.deviceName).trim(),
        deviceKind: identity.deviceKind,
        hostname: identity.hostname,
        platform: identity.platform,
        osFamily: identity.osFamily,
        connectionMode: identity.connectionMode,
        capabilities: identity.capabilities,
        windowsUser: identity.windowsUser,
        lastSeenAt: new Date(),
      },
    });

    await prisma.humanActivityEvent.create({
      data: {
        humanAgentId: humanAgent.id,
        deviceId: device.id,
        source: "LOCAL_DEVICE_BOOTSTRAP",
        eventType: "DEVICE_ENROLLED",
        summary: `Registered local device ${device.deviceName}`,
        payload: { hostname: device.hostname, platform: device.platform, windowsUser: device.windowsUser },
      },
    });

    res.status(201).json({ humanAgent, device, created: true });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to register local device." });
  }
});

dataHubRouter.post("/human-agents/:id/devices", async (req, res) => {
  try {
    const body = req.body ?? {};
    const humanAgent = await prisma.humanAgent.findUnique({ where: { id: req.params.id } });
    if (!humanAgent) return res.status(404).json({ error: "Human agent not found." });

    const deviceKind = normalizeChoice(body.deviceKind, deviceKinds, "OTHER");
    const osFamily = normalizeChoice(body.osFamily, osFamilies, deviceKind === "IOS" ? "IOS" : deviceKind === "ANDROID" ? "ANDROID" : "OTHER");
    const connectionMode = normalizeChoice(body.connectionMode, connectionModes, deviceKind === "IOS" || deviceKind === "ANDROID" ? "MOBILE_RUNTIME" : "MANUAL");
    const deviceName = String(body.deviceName || `${humanAgent.displayName} ${deviceKind} device`).trim();
    const hostname = String(body.hostname || `${deviceKind.toLowerCase()}-${Date.now()}`).trim();
    const platform = String(body.platform || osFamily).trim();

    const device = await prisma.humanDevice.create({
      data: {
        humanAgentId: humanAgent.id,
        deviceName,
        deviceKind,
        hostname,
        platform,
        osFamily,
        connectionMode,
        capabilities: Array.isArray(body.capabilities) && body.capabilities.length ? body.capabilities.map(String) : mobileCapabilities(deviceKind),
        windowsUser: body.windowsUser ? String(body.windowsUser).trim() : null,
        lastSeenAt: null,
      },
    });

    await prisma.humanActivityEvent.create({
      data: {
        humanAgentId: humanAgent.id,
        deviceId: device.id,
        source: "DEVICE_MANUAL_ENROLLMENT",
        eventType: "DEVICE_CREATED",
        summary: `Added ${deviceKind} device ${deviceName}`,
        payload: { deviceKind, osFamily, connectionMode, platform },
      },
    });

    res.status(201).json({ device });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to add human device." });
  }
});

dataHubRouter.get("/file-sources", async (_req, res) => {
  const sources = await prisma.fileSource.findMany({
    include: {
      organizationUnit: true,
      humanAgent: true,
      _count: { select: { inventoryItems: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
  res.json({ fileSources: sources });
});

dataHubRouter.post("/file-sources", async (req, res) => {
  try {
    const body = req.body ?? {};
    const label = String(body.label || "").trim();
    if (!label) return res.status(400).json({ error: "File source label is required." });
    const rootPath = normalizeFileSourcePath(body.rootPath);
    if (!(await exists(rootPath))) return res.status(400).json({ error: "Folder path does not exist or is not accessible." });
    const folderStats = await stat(rootPath);
    if (!folderStats.isDirectory()) return res.status(400).json({ error: "Folder path must point to a directory." });

    const organizationUnitId = await ensureOrganizationUnitPath(body.organizationPath);
    const humanAgentId = body.humanAgentId ? String(body.humanAgentId) : null;
    if (humanAgentId) {
      const humanAgent = await prisma.humanAgent.findUnique({ where: { id: humanAgentId } });
      if (!humanAgent) return res.status(400).json({ error: "Selected human agent does not exist." });
    }

    const sourceType = normalizeChoice(body.sourceType, fileSourceTypes, "SHARED_FOLDER");
    const scanMode = normalizeChoice(body.scanMode, fileScanModes, "MANUAL");
    const source = await prisma.fileSource.create({
      data: {
        label,
        rootPath,
        sourceType,
        organizationUnitId,
        humanAgentId,
        projectKey: body.projectKey ? String(body.projectKey).trim() : null,
        scanMode,
        maxDepth: parsePositiveLimit(body.maxDepth, 4, 20),
        maxFiles: parsePositiveLimit(body.maxFiles, 2000, 100000),
      },
      include: { organizationUnit: true, humanAgent: true, _count: { select: { inventoryItems: true } } },
    });

    res.status(201).json({ fileSource: source });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create file source." });
  }
});

dataHubRouter.post("/file-sources/:id/scan", async (req, res) => {
  try {
    const source = await prisma.fileSource.findUnique({ where: { id: req.params.id } });
    if (!source) return res.status(404).json({ error: "File source not found." });

    const maxDepth = parsePositiveLimit(req.body?.maxDepth, source.maxDepth, 20);
    const maxFiles = parsePositiveLimit(req.body?.maxFiles, source.maxFiles, 100000);
    const scan = await scanFolderTree(source.rootPath, maxDepth, maxFiles);

    for (const item of scan.items) {
      await prisma.fileInventoryItem.upsert({
        where: { fileSourceId_absolutePath: { fileSourceId: source.id, absolutePath: item.absolutePath } },
        update: {
          relativePath: item.relativePath,
          name: item.name,
          extension: item.extension,
          itemType: item.itemType,
          sizeBytes: item.sizeBytes,
          modifiedAt: item.modifiedAt,
          createdAtFs: item.createdAtFs,
          metadata: item.metadata,
          lastSeenAt: new Date(),
        },
        create: {
          fileSourceId: source.id,
          absolutePath: item.absolutePath,
          relativePath: item.relativePath,
          name: item.name,
          extension: item.extension,
          itemType: item.itemType,
          sizeBytes: item.sizeBytes,
          modifiedAt: item.modifiedAt,
          createdAtFs: item.createdAtFs,
          metadata: item.metadata,
        },
      });
    }

    const updated = await prisma.fileSource.update({
      where: { id: source.id },
      data: {
        lastScanAt: new Date(),
        lastScanSummary: scan.summary,
        status: scan.summary.errors.length ? "NEEDS_REVIEW" : "READY",
      },
      include: { organizationUnit: true, humanAgent: true, _count: { select: { inventoryItems: true } } },
    });

    const root = await ensureDataHub();
    const day = new Date().toISOString().slice(0, 10);
    const auditFolder = join(root, "audit", "connector-syncs", day);
    await mkdir(auditFolder, { recursive: true });
    await writeFile(
      join(auditFolder, `${new Date().toISOString().replace(/[:.]/g, "-")}_file-source_${source.id}_scan.json`),
      JSON.stringify({ fileSourceId: source.id, label: source.label, summary: scan.summary }, null, 2),
      "utf8",
    );

    res.json({ fileSource: updated, summary: scan.summary });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to scan file source." });
  }
});

dataHubRouter.post("/file-sources/:id/extract", async (req, res) => {
  const job = await prisma.extractionJob.create({
    data: { sourceType: "FILE_SOURCE", sourceId: req.params.id, fileSourceId: req.params.id, status: "RUNNING", startedAt: new Date() },
  });
  try {
    const source = await prisma.fileSource.findUnique({ where: { id: req.params.id }, include: { inventoryItems: true } });
    if (!source) return res.status(404).json({ error: "File source not found." });

    let count = 0;
    for (const item of source.inventoryItems) {
      const mapping = await mappingForPath(item.absolutePath);
      const recordType = mapping?.recordType || inferRecordType(item.extension, item.itemType);
      const contentText = item.itemType === "FILE" ? await readTextPreview(item.absolutePath, item.extension) : null;
      const summaryParts = [
        item.itemType,
        item.extension || "no extension",
        item.sizeBytes !== null && item.sizeBytes !== undefined ? `${item.sizeBytes.toString()} bytes` : "",
      ].filter(Boolean);

      await prisma.cleanRecord.upsert({
        where: { sourceType_sourceId: { sourceType: "FILE_INVENTORY_ITEM", sourceId: item.id } },
        update: {
          recordType,
          title: item.name,
          summary: summaryParts.join(" / "),
          contentText,
          structuredData: {
            absolutePath: item.absolutePath,
            relativePath: item.relativePath,
            extension: item.extension,
            itemType: item.itemType,
            modifiedAt: item.modifiedAt ? item.modifiedAt.toISOString() : null,
            fileSourceId: source.id,
            fileSourceLabel: source.label,
          },
          sourcePath: item.absolutePath,
          organizationUnitId: mapping?.organizationUnitId || source.organizationUnitId || null,
          humanAgentId: mapping?.humanAgentId || source.humanAgentId || null,
          projectKey: mapping?.projectKey || source.projectKey || null,
          fileInventoryItemId: item.id,
          confidence: mapping ? 0.9 : 0.6,
          status: "ACTIVE",
        },
        create: {
          recordType,
          title: item.name,
          summary: summaryParts.join(" / "),
          contentText,
          structuredData: {
            absolutePath: item.absolutePath,
            relativePath: item.relativePath,
            extension: item.extension,
            itemType: item.itemType,
            modifiedAt: item.modifiedAt ? item.modifiedAt.toISOString() : null,
            fileSourceId: source.id,
            fileSourceLabel: source.label,
          },
          sourceType: "FILE_INVENTORY_ITEM",
          sourceId: item.id,
          sourcePath: item.absolutePath,
          organizationUnitId: mapping?.organizationUnitId || source.organizationUnitId || null,
          humanAgentId: mapping?.humanAgentId || source.humanAgentId || null,
          projectKey: mapping?.projectKey || source.projectKey || null,
          fileInventoryItemId: item.id,
          confidence: mapping ? 0.9 : 0.6,
        },
      });
      count += 1;
    }

    const summary = { extracted: count, fileSourceId: source.id, fileSourceLabel: source.label };
    await prisma.extractionJob.update({ where: { id: job.id }, data: { status: "COMPLETED", completedAt: new Date(), recordCount: count, summary } });
    await writeReadableTrail({ trailType: "EXTRACTION", title: `Extracted ${count} clean records`, summary: `File source: ${source.label}`, projectKey: source.projectKey, humanAgentId: source.humanAgentId, payload: summary });
    res.json({ ok: true, jobId: job.id, summary });
  } catch (error: any) {
    await prisma.extractionJob.update({ where: { id: job.id }, data: { status: "FAILED", completedAt: new Date(), errorMessage: error.message || "Extraction failed." } }).catch(() => null);
    res.status(400).json({ error: error.message ?? "Unable to extract file source." });
  }
});

dataHubRouter.get("/clean-records", async (req, res) => {
  const limit = parsePositiveLimit(req.query.limit, 100, 1000);
  const records = await prisma.cleanRecord.findMany({
    take: limit,
    include: { organizationUnit: true, humanAgent: true, fileInventoryItem: true },
    orderBy: { updatedAt: "desc" },
  });
  res.json({ cleanRecords: records });
});

dataHubRouter.get("/mapping-rules", async (_req, res) => {
  const rules = await prisma.mappingRule.findMany({ include: { organizationUnit: true, humanAgent: true }, orderBy: [{ priority: "asc" }, { createdAt: "desc" }] });
  res.json({ mappingRules: rules });
});

dataHubRouter.post("/mapping-rules", async (req, res) => {
  try {
    const body = req.body ?? {};
    const label = String(body.label || "").trim();
    const pattern = String(body.pattern || "").trim();
    if (!label || !pattern) return res.status(400).json({ error: "Mapping rule label and pattern are required." });
    const organizationUnitId = await ensureOrganizationUnitPath(body.organizationPath);
    const rule = await prisma.mappingRule.create({
      data: {
        label,
        sourceType: String(body.sourceType || "FILE_PATH"),
        matchType: String(body.matchType || "CONTAINS").toUpperCase(),
        pattern,
        recordType: body.recordType ? String(body.recordType).trim() : null,
        organizationUnitId,
        humanAgentId: body.humanAgentId ? String(body.humanAgentId) : null,
        projectKey: body.projectKey ? String(body.projectKey).trim() : null,
        priority: parsePositiveLimit(body.priority, 100, 100000),
        isActive: body.isActive === undefined ? true : Boolean(body.isActive),
      },
      include: { organizationUnit: true, humanAgent: true },
    });
    res.status(201).json({ mappingRule: rule });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create mapping rule." });
  }
});

dataHubRouter.get("/human-tasks", async (_req, res) => {
  try {
    const tasks = await prisma.humanTask.findMany({ include: { assigneeHumanAgent: true, sourceRecord: true }, orderBy: { updatedAt: "desc" } });
    res.json({ humanTasks: tasks });
  } catch (error: any) {
    console.error("Failed to load human tasks", error?.message ?? error);
    res.status(503).json({ error: "CashGrab database is not reachable.", humanTasks: [] });
  }
});

dataHubRouter.post("/human-tasks", async (req, res) => {
  try {
    const body = req.body ?? {};
    const title = String(body.title || "").trim();
    if (!title) return res.status(400).json({ error: "Task title is required." });
    const task = await prisma.humanTask.create({
      data: {
        title,
        description: body.description ? String(body.description) : "",
        status: body.status ? String(body.status) : "OPEN",
        assigneeHumanAgentId: body.assigneeHumanAgentId ? String(body.assigneeHumanAgentId) : null,
        workflowId: body.workflowId ? String(body.workflowId) : null,
        sessionId: body.sessionId ? String(body.sessionId) : null,
        workflowLineId: body.workflowLineId ? String(body.workflowLineId) : null,
        parentWorkflowTaskId: body.parentWorkflowTaskId ? String(body.parentWorkflowTaskId) : null,
        targetAgentId: body.targetAgentId ? String(body.targetAgentId) : null,
        actionType: body.actionType ? String(body.actionType) : "RESPOND_OR_APPROVE",
        inputPayload: body.inputPayload || null,
        responsePayload: body.responsePayload || null,
        sourceRecordId: body.sourceRecordId ? String(body.sourceRecordId) : null,
        dueAt: body.dueAt ? new Date(body.dueAt) : null,
      },
      include: { assigneeHumanAgent: true, sourceRecord: true },
    });
    await writeReadableTrail({ trailType: "HUMAN_TASK", title: `Task created: ${task.title}`, summary: task.description, humanAgentId: task.assigneeHumanAgentId, sessionId: task.sessionId, payload: { taskId: task.id } });
    res.status(201).json({ humanTask: task });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create human task." });
  }
});

dataHubRouter.patch("/human-tasks/:id", async (req, res) => {
  try {
    const body = req.body ?? {};
    const status = body.status ? String(body.status) : undefined;
    const task = await prisma.humanTask.update({
      where: { id: req.params.id },
      data: {
        ...(status ? { status, completedAt: status === "DONE" || status === "CLOSED" ? new Date() : undefined } : {}),
        ...(body.description !== undefined ? { description: String(body.description) } : {}),
        ...(body.assigneeHumanAgentId !== undefined ? { assigneeHumanAgentId: body.assigneeHumanAgentId || null } : {}),
        ...(body.responsePayload !== undefined ? { responsePayload: body.responsePayload || null } : {}),
      },
      include: { assigneeHumanAgent: true, sourceRecord: true },
    });
    res.json({ humanTask: task });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update human task." });
  }
});

dataHubRouter.post("/human-tasks/:id/respond", async (req, res) => {
  try {
    const body = req.body ?? {};
    const action = String(body.action || "RESPOND").toUpperCase() === "APPROVE" ? "APPROVE" : "RESPOND";
    const prompt = body.prompt === undefined ? "" : String(body.prompt);

    const humanTask = await prisma.humanTask.findUnique({
      where: { id: req.params.id },
      include: { assigneeHumanAgent: true },
    });
    if (!humanTask) return res.status(404).json({ error: "Human task not found." });
    if (!humanTask.sessionId) return res.status(400).json({ error: "This human task is not attached to a workflow session." });
    if (!humanTask.targetAgentId && !(humanTask as any).targetWorkflowNodeId) return res.status(400).json({ error: "This human task has no target agent or workflow node to resume into." });
    if (humanTask.status === "DONE" || humanTask.status === "CLOSED") return res.status(409).json({ error: "This human task has already been completed." });
    if (isSessionRunning(humanTask.sessionId)) return res.status(409).json({ error: "Session is still running. Wait for it to pause before responding." });

    const aeSnapshot = action === "RESPOND" && humanTask.actionType === "FOOTBMAC_MOVEMENT_PROMPT"
      ? await captureAfterEffectsTimelineSnapshot(humanTask.sessionId, humanTask.id)
      : null;

    const responsePayload = {
      action,
      prompt,
      humanAgentId: humanTask.assigneeHumanAgentId ?? null,
      respondedAt: new Date().toISOString(),
      ...(aeSnapshot ? { aeSnapshot } : {}),
    };
    const resumePayload = WorkflowRunner.buildHumanResumePayload(humanTask, action, prompt);
    if (aeSnapshot) (resumePayload as any).aeSnapshot = aeSnapshot;
    const originalInput: any = humanTask.inputPayload || {};

    const createdTask = (humanTask as any).targetWorkflowNodeId
      ? await (prisma as any).workflowNodeTask.create({
          data: {
            sessionId: humanTask.sessionId,
            workflowId: humanTask.workflowId ?? null,
            nodeId: (humanTask as any).targetWorkflowNodeId,
            parentNodeTaskId: (humanTask as any).parentWorkflowNodeTaskId ?? null,
            branchKey: originalInput.branchKey || ("human:" + humanTask.id),
            status: "PENDING",
            inputPayload: resumePayload as any,
          },
        })
      : await (prisma as any).workflowTask.create({
          data: {
            sessionId: humanTask.sessionId,
            workflowId: humanTask.workflowId ?? null,
            agentId: humanTask.targetAgentId,
            lineId: humanTask.workflowLineId ?? null,
            parentTaskId: humanTask.parentWorkflowTaskId ?? null,
            branchKey: originalInput.branchKey || (humanTask.workflowLineId ? humanTask.workflowLineId + ":human" : "human:" + humanTask.id),
            status: "PENDING",
            inputPayload: resumePayload as any,
          },
        });

    const updatedTask = await prisma.humanTask.update({
      where: { id: humanTask.id },
      data: {
        status: "DONE",
        completedAt: new Date(),
        responsePayload,
      },
      include: { assigneeHumanAgent: true, sourceRecord: true },
    });

    await writeReadableTrail({
      trailType: "HUMAN_WORKFLOW_RESPONSE",
      title: `Human workflow response: ${updatedTask.title}`,
      summary: action === "APPROVE" ? "Approved. Workflow resumed." : prompt,
      humanAgentId: updatedTask.assigneeHumanAgentId,
      sessionId: updatedTask.sessionId,
      payload: { humanTaskId: updatedTask.id, workflowTaskId: createdTask.id, action },
    });

    const resumed = launchResumeRun({
      sessionId: humanTask.sessionId,
      workflowId: humanTask.workflowId ?? null,
      reason: "human_task_" + action.toLowerCase(),
    });

    res.json({ humanTask: updatedTask, workflowTask: createdTask, resumed });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to respond to human workflow task." });
  }
});

dataHubRouter.get("/audit-trails", async (req, res) => {
  const limit = parsePositiveLimit(req.query.limit, 100, 1000);
  const entries = await prisma.auditTrailEntry.findMany({ take: limit, include: { humanAgent: true }, orderBy: { createdAt: "desc" } });
  res.json({ auditTrails: entries });
});

dataHubRouter.post("/artifacts", async (req, res) => {
  try {
    const body = req.body ?? {};
    const title = String(body.title || "").trim();
    if (!title) return res.status(400).json({ error: "Artifact title is required." });
    const artifact = await prisma.businessArtifact.create({
      data: {
        title,
        artifactType: body.artifactType ? String(body.artifactType) : "FILE",
        filePath: body.filePath ? String(body.filePath) : null,
        mimeType: body.mimeType ? String(body.mimeType) : null,
        projectKey: body.projectKey ? String(body.projectKey) : null,
        sourceRecordId: body.sourceRecordId ? String(body.sourceRecordId) : null,
        sessionId: body.sessionId ? String(body.sessionId) : null,
        metadata: body.metadata || null,
      },
    });
    res.status(201).json({ artifact });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to register artifact." });
  }
});

dataHubRouter.get("/access-rules", async (_req, res) => {
  const rules = await prisma.accessRule.findMany({ orderBy: { updatedAt: "desc" } });
  res.json({ accessRules: rules });
});

dataHubRouter.post("/access-rules", async (req, res) => {
  try {
    const body = req.body ?? {};
    const rule = await prisma.accessRule.create({
      data: {
        subjectType: String(body.subjectType || "ADMIN"),
        subjectId: body.subjectId ? String(body.subjectId) : null,
        resourceType: String(body.resourceType || "ALL"),
        resourceId: body.resourceId ? String(body.resourceId) : null,
        role: String(body.role || "OWNER"),
        effect: body.effect === "DENY" ? "DENY" : "ALLOW",
      },
    });
    res.status(201).json({ accessRule: rule });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create access rule." });
  }
});

dataHubRouter.get("/workflow-stages", async (req, res) => {
  const where = req.query.workflowId ? { workflowId: String(req.query.workflowId) } : {};
  const stages = await prisma.workflowStage.findMany({
    where,
    include: { policies: { include: { permissionRules: true } }, fileBindings: true },
    orderBy: [{ position: "asc" }, { updatedAt: "desc" }],
  });
  res.json({ workflowStages: stages });
});

dataHubRouter.post("/workflow-stages", async (req, res) => {
  try {
    const body = req.body ?? {};
    const workflowId = String(body.workflowId || "").trim();
    const name = String(body.name || "").trim();
    if (!workflowId) return res.status(400).json({ error: "workflowId is required." });
    if (!name) return res.status(400).json({ error: "Stage name is required." });
    const stageKey = String(body.stageKey || name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "stage").trim();
    const stage = await prisma.workflowStage.upsert({
      where: { workflowId_stageKey: { workflowId, stageKey } },
      update: {
        name,
        description: body.description ? String(body.description) : "",
        position: Number.isInteger(Number(body.position)) ? Number(body.position) : 0,
        isStart: Boolean(body.isStart),
        isFinal: Boolean(body.isFinal),
      },
      create: {
        workflowId,
        name,
        stageKey,
        description: body.description ? String(body.description) : "",
        position: Number.isInteger(Number(body.position)) ? Number(body.position) : 0,
        isStart: Boolean(body.isStart),
        isFinal: Boolean(body.isFinal),
      },
    });
    await writeReadableTrail({ trailType: "WORKFLOW_STAGE", title: `Workflow stage saved: ${stage.name}`, payload: { stageId: stage.id, workflowId } });
    res.status(201).json({ workflowStage: stage });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to save workflow stage." });
  }
});

dataHubRouter.get("/workflow-stage-policies", async (req, res) => {
  const where = req.query.workflowStageId ? { workflowStageId: String(req.query.workflowStageId) } : {};
  const policies = await prisma.workflowStagePolicy.findMany({
    where,
    include: { workflowStage: true, permissionRules: true },
    orderBy: { updatedAt: "desc" },
  });
  res.json({ workflowStagePolicies: policies });
});

dataHubRouter.post("/workflow-stage-policies", async (req, res) => {
  try {
    const body = req.body ?? {};
    const workflowStageId = String(body.workflowStageId || "").trim();
    const name = String(body.name || "").trim();
    if (!workflowStageId) return res.status(400).json({ error: "workflowStageId is required." });
    if (!name) return res.status(400).json({ error: "Policy name is required." });
    const policy = await prisma.workflowStagePolicy.create({
      data: {
        workflowStageId,
        name,
        policyType: String(body.policyType || "ACCESS"),
        appliesTo: String(body.appliesTo || "FILES"),
        onEvent: String(body.onEvent || "ENTER_STAGE"),
        isActive: body.isActive === undefined ? true : Boolean(body.isActive),
        metadata: body.metadata || null,
      },
    });
    await writeReadableTrail({ trailType: "WORKFLOW_STAGE_POLICY", title: `Stage policy created: ${policy.name}`, payload: { policyId: policy.id, workflowStageId } });
    res.status(201).json({ workflowStagePolicy: policy });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create workflow stage policy." });
  }
});

dataHubRouter.post("/workflow-stage-permission-rules", async (req, res) => {
  try {
    const body = req.body ?? {};
    const policyId = String(body.policyId || "").trim();
    if (!policyId) return res.status(400).json({ error: "policyId is required." });
    const rule = await prisma.workflowStagePermissionRule.create({
      data: {
        policyId,
        subjectType: String(body.subjectType || "ROLE"),
        subjectId: body.subjectId ? String(body.subjectId) : null,
        subjectRole: body.subjectRole ? String(body.subjectRole) : null,
        resourceType: String(body.resourceType || "BOUND_FILE"),
        resourceId: body.resourceId ? String(body.resourceId) : null,
        action: String(body.action || "VIEW"),
        effect: body.effect === "DENY" ? "DENY" : "ALLOW",
        priority: Number.isInteger(Number(body.priority)) ? Number(body.priority) : 100,
        conditions: body.conditions || null,
      },
    });
    res.status(201).json({ workflowStagePermissionRule: rule });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create workflow stage permission rule." });
  }
});

dataHubRouter.get("/workflow-file-bindings", async (req, res) => {
  const where: any = {};
  if (req.query.workflowId) where.workflowId = String(req.query.workflowId);
  if (req.query.workflowStageId) where.workflowStageId = String(req.query.workflowStageId);
  const bindings = await prisma.workflowFileBinding.findMany({
    where,
    include: { workflow: true, workflowStage: true, fileInventoryItem: true, businessArtifact: true },
    orderBy: { updatedAt: "desc" },
  });
  res.json({ workflowFileBindings: bindings });
});

dataHubRouter.post("/workflow-file-bindings", async (req, res) => {
  try {
    const body = req.body ?? {};
    const workflowId = String(body.workflowId || "").trim();
    if (!workflowId) return res.status(400).json({ error: "workflowId is required." });
    const binding = await prisma.workflowFileBinding.create({
      data: {
        workflowId,
        workflowStageId: body.workflowStageId ? String(body.workflowStageId) : null,
        fileInventoryItemId: body.fileInventoryItemId ? String(body.fileInventoryItemId) : null,
        businessArtifactId: body.businessArtifactId ? String(body.businessArtifactId) : null,
        projectKey: body.projectKey ? String(body.projectKey) : null,
        bindingRole: String(body.bindingRole || "WORKING_FILE"),
        requiredState: body.requiredState ? String(body.requiredState) : null,
        currentState: body.currentState ? String(body.currentState) : null,
        metadata: body.metadata || null,
      },
    });
    res.status(201).json({ workflowFileBinding: binding });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create workflow file binding." });
  }
});

dataHubRouter.get("/workflow-permission-actions", async (req, res) => {
  const where: any = {};
  if (req.query.workflowId) where.workflowId = String(req.query.workflowId);
  if (req.query.workflowStageId) where.workflowStageId = String(req.query.workflowStageId);
  if (req.query.status) where.status = String(req.query.status);
  const actions = await prisma.workflowPermissionAction.findMany({
    where,
    include: { workflow: true, workflowStage: true, workflowFileBinding: true, connectorProfile: true },
    orderBy: { requestedAt: "desc" },
  });
  res.json({ workflowPermissionActions: actions });
});

dataHubRouter.post("/workflow-permission-actions", async (req, res) => {
  try {
    const body = req.body ?? {};
    const workflowId = String(body.workflowId || "").trim();
    if (!workflowId) return res.status(400).json({ error: "workflowId is required." });
    const action = await prisma.workflowPermissionAction.create({
      data: {
        workflowId,
        workflowStageId: body.workflowStageId ? String(body.workflowStageId) : null,
        workflowFileBindingId: body.workflowFileBindingId ? String(body.workflowFileBindingId) : null,
        connectorProfileId: body.connectorProfileId ? String(body.connectorProfileId) : null,
        actionType: String(body.actionType || "SET_PERMISSION"),
        providerAction: body.providerAction ? String(body.providerAction) : null,
        subjectType: String(body.subjectType || "ROLE"),
        subjectId: body.subjectId ? String(body.subjectId) : null,
        subjectRole: body.subjectRole ? String(body.subjectRole) : null,
        resourceType: String(body.resourceType || "BOUND_FILE"),
        resourceId: body.resourceId ? String(body.resourceId) : null,
        requestedEffect: body.requestedEffect === "DENY" ? "DENY" : "ALLOW",
        status: String(body.status || "PLANNED"),
        payload: body.payload || null,
      },
    });
    await writeReadableTrail({ trailType: "PERMISSION_ACTION", title: `Permission action planned: ${action.actionType}`, payload: { actionId: action.id, workflowId } });
    res.status(201).json({ workflowPermissionAction: action });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create workflow permission action." });
  }
});

dataHubRouter.post("/workflow-permission-actions/:id/mark-executed", async (req, res) => {
  try {
    const body = req.body ?? {};
    const action = await prisma.workflowPermissionAction.update({
      where: { id: req.params.id },
      data: {
        status: String(body.status || "EXECUTED"),
        result: body.result || null,
        errorMessage: body.errorMessage ? String(body.errorMessage) : null,
        executedAt: new Date(),
      },
    });
    res.json({ workflowPermissionAction: action });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update workflow permission action." });
  }
});

dataHubRouter.get("/file-version-snapshots", async (req, res) => {
  const where: any = {};
  if (req.query.workflowId) where.workflowId = String(req.query.workflowId);
  if (req.query.workflowStageId) where.workflowStageId = String(req.query.workflowStageId);
  if (req.query.fileInventoryItemId) where.fileInventoryItemId = String(req.query.fileInventoryItemId);
  const snapshots = await prisma.fileVersionSnapshot.findMany({
    where,
    include: { workflow: true, workflowStage: true, workflowFileBinding: true, fileInventoryItem: true, businessArtifact: true },
    orderBy: { createdAt: "desc" },
  });
  res.json({ fileVersionSnapshots: snapshots });
});

dataHubRouter.post("/file-version-snapshots", async (req, res) => {
  try {
    const body = req.body ?? {};
    const snapshot = await prisma.fileVersionSnapshot.create({
      data: {
        workflowId: body.workflowId ? String(body.workflowId) : null,
        workflowStageId: body.workflowStageId ? String(body.workflowStageId) : null,
        workflowFileBindingId: body.workflowFileBindingId ? String(body.workflowFileBindingId) : null,
        fileInventoryItemId: body.fileInventoryItemId ? String(body.fileInventoryItemId) : null,
        businessArtifactId: body.businessArtifactId ? String(body.businessArtifactId) : null,
        sourceType: String(body.sourceType || "FILE"),
        sourceId: body.sourceId ? String(body.sourceId) : null,
        versionLabel: body.versionLabel ? String(body.versionLabel) : null,
        filePath: body.filePath ? String(body.filePath) : null,
        checksum: body.checksum ? String(body.checksum) : null,
        sizeBytes: body.sizeBytes ? BigInt(body.sizeBytes) : null,
        snapshotReason: String(body.snapshotReason || "STAGE_TRANSITION"),
        metadata: body.metadata || null,
      },
    });
    res.status(201).json({ fileVersionSnapshot: { ...snapshot, sizeBytes: snapshot.sizeBytes?.toString() ?? null } });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create file version snapshot." });
  }
});

dataHubRouter.get("/conflict-events", async (req, res) => {
  const where: any = {};
  if (req.query.workflowId) where.workflowId = String(req.query.workflowId);
  if (req.query.status) where.status = String(req.query.status);
  const conflicts = await prisma.conflictEvent.findMany({
    where,
    include: { workflow: true, workflowStage: true, workflowFileBinding: true, fileInventoryItem: true, businessArtifact: true },
    orderBy: { detectedAt: "desc" },
  });
  res.json({ conflictEvents: conflicts });
});

dataHubRouter.post("/conflict-events", async (req, res) => {
  try {
    const body = req.body ?? {};
    const title = String(body.title || "").trim();
    if (!title) return res.status(400).json({ error: "Conflict title is required." });
    const conflict = await prisma.conflictEvent.create({
      data: {
        workflowId: body.workflowId ? String(body.workflowId) : null,
        workflowStageId: body.workflowStageId ? String(body.workflowStageId) : null,
        workflowFileBindingId: body.workflowFileBindingId ? String(body.workflowFileBindingId) : null,
        fileInventoryItemId: body.fileInventoryItemId ? String(body.fileInventoryItemId) : null,
        businessArtifactId: body.businessArtifactId ? String(body.businessArtifactId) : null,
        conflictType: String(body.conflictType || "UNKNOWN"),
        severity: String(body.severity || "MEDIUM"),
        status: String(body.status || "OPEN"),
        title,
        summary: body.summary ? String(body.summary) : "",
        detectedBy: String(body.detectedBy || "BOARDROOM"),
        payload: body.payload || null,
      },
    });
    await writeReadableTrail({ trailType: "CONFLICT_EVENT", title: `Conflict detected: ${conflict.title}`, summary: conflict.summary, payload: { conflictId: conflict.id } });
    res.status(201).json({ conflictEvent: conflict });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create conflict event." });
  }
});

dataHubRouter.patch("/conflict-events/:id", async (req, res) => {
  try {
    const body = req.body ?? {};
    const status = body.status ? String(body.status) : undefined;
    const conflict = await prisma.conflictEvent.update({
      where: { id: req.params.id },
      data: {
        ...(status ? { status, resolvedAt: status === "RESOLVED" || status === "CLOSED" ? new Date() : undefined } : {}),
        ...(body.resolution !== undefined ? { resolution: body.resolution || null } : {}),
        ...(body.summary !== undefined ? { summary: String(body.summary) } : {}),
      },
    });
    res.json({ conflictEvent: conflict });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update conflict event." });
  }
});

dataHubRouter.get("/sync-schedules", async (_req, res) => {
  const schedules = await prisma.syncSchedule.findMany({ orderBy: { updatedAt: "desc" } });
  res.json({ syncSchedules: schedules });
});

dataHubRouter.post("/sync-schedules", async (req, res) => {
  try {
    const body = req.body ?? {};
    const schedule = await prisma.syncSchedule.create({
      data: {
        label: String(body.label || "New sync schedule"),
        targetType: String(body.targetType || "FILE_SOURCE"),
        targetId: String(body.targetId || ""),
        action: String(body.action || "SYNC"),
        intervalMinutes: parsePositiveLimit(body.intervalMinutes, 60, 525600),
        isEnabled: Boolean(body.isEnabled),
        nextRunAt: body.nextRunAt ? new Date(body.nextRunAt) : null,
      },
    });
    res.status(201).json({ syncSchedule: schedule });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create sync schedule." });
  }
});

dataHubRouter.get("/connector-profiles", async (_req, res) => {
  const connectors = await prisma.connectorProfile.findMany({ include: { syncJobs: { take: 3, orderBy: { createdAt: "desc" } } }, orderBy: { updatedAt: "desc" } });
  res.json({ connectorProfiles: connectors });
});

dataHubRouter.post("/connector-profiles", async (req, res) => {
  try {
    const body = req.body ?? {};
    const label = String(body.label || "").trim();
    if (!label) return res.status(400).json({ error: "Connector label is required." });
    const connector = await prisma.connectorProfile.create({
      data: {
        label,
        connectorType: String(body.connectorType || "GENERIC"),
        status: String(body.status || "READY_FOR_CONFIG"),
        config: body.config || null,
      },
    });
    res.status(201).json({ connectorProfile: connector });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create connector profile." });
  }
});

dataHubRouter.get("/connector-permission-scopes", async (req, res) => {
  const where: any = {};
  if (req.query.connectorProfileId) where.connectorProfileId = String(req.query.connectorProfileId);
  if (req.query.category) where.category = String(req.query.category);
  const scopes = await prisma.connectorPermissionScope.findMany({
    where,
    include: { connectorProfile: true },
    orderBy: [{ category: "asc" }, { scopeKey: "asc" }],
  });
  res.json({ connectorPermissionScopes: scopes });
});

dataHubRouter.post("/connector-permission-scopes", async (req, res) => {
  try {
    const body = req.body ?? {};
    const connectorProfileId = String(body.connectorProfileId || "").trim();
    const scopeKey = String(body.scopeKey || "").trim();
    if (!connectorProfileId) return res.status(400).json({ error: "connectorProfileId is required." });
    if (!scopeKey) return res.status(400).json({ error: "scopeKey is required." });
    const scope = await prisma.connectorPermissionScope.upsert({
      where: { connectorProfileId_scopeKey: { connectorProfileId, scopeKey } },
      update: {
        label: String(body.label || scopeKey),
        category: String(body.category || "READ"),
        description: body.description ? String(body.description) : "",
        nativeScope: body.nativeScope ? String(body.nativeScope) : null,
        isGranted: Boolean(body.isGranted),
        grantedAt: body.isGranted ? new Date() : null,
        metadata: body.metadata || null,
      },
      create: {
        connectorProfileId,
        scopeKey,
        label: String(body.label || scopeKey),
        category: String(body.category || "READ"),
        description: body.description ? String(body.description) : "",
        nativeScope: body.nativeScope ? String(body.nativeScope) : null,
        isGranted: Boolean(body.isGranted),
        grantedAt: body.isGranted ? new Date() : null,
        metadata: body.metadata || null,
      },
    });
    res.status(201).json({ connectorPermissionScope: scope });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to save connector permission scope." });
  }
});

dataHubRouter.get("/external-principal-maps", async (req, res) => {
  const where: any = {};
  if (req.query.connectorProfileId) where.connectorProfileId = String(req.query.connectorProfileId);
  if (req.query.principalType) where.principalType = String(req.query.principalType);
  if (req.query.status) where.status = String(req.query.status);
  const maps = await prisma.externalPrincipalMap.findMany({
    where,
    include: { connectorProfile: true, humanAgent: true, agent: true, organizationUnit: true },
    orderBy: { updatedAt: "desc" },
  });
  res.json({ externalPrincipalMaps: maps });
});

dataHubRouter.post("/external-principal-maps", async (req, res) => {
  try {
    const body = req.body ?? {};
    const connectorProfileId = String(body.connectorProfileId || "").trim();
    const externalId = String(body.externalId || "").trim();
    if (!connectorProfileId) return res.status(400).json({ error: "connectorProfileId is required." });
    if (!externalId) return res.status(400).json({ error: "externalId is required." });
    const map = await prisma.externalPrincipalMap.create({
      data: {
        connectorProfileId,
        principalType: String(body.principalType || "HUMAN_AGENT"),
        humanAgentId: body.humanAgentId ? String(body.humanAgentId) : null,
        agentId: body.agentId ? String(body.agentId) : null,
        organizationUnitId: body.organizationUnitId ? String(body.organizationUnitId) : null,
        externalId,
        externalUsername: body.externalUsername ? String(body.externalUsername) : null,
        externalEmail: body.externalEmail ? String(body.externalEmail) : null,
        displayName: body.displayName ? String(body.displayName) : null,
        status: String(body.status || "ACTIVE"),
        metadata: body.metadata || null,
      },
    });
    await writeReadableTrail({ trailType: "EXTERNAL_PRINCIPAL_MAP", title: `External principal mapped: ${map.displayName || map.externalId}`, payload: { mapId: map.id, connectorProfileId } });
    res.status(201).json({ externalPrincipalMap: map });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create external principal map." });
  }
});

dataHubRouter.get("/external-resource-maps", async (req, res) => {
  const where: any = {};
  if (req.query.connectorProfileId) where.connectorProfileId = String(req.query.connectorProfileId);
  if (req.query.resourceType) where.resourceType = String(req.query.resourceType);
  if (req.query.projectKey) where.projectKey = String(req.query.projectKey);
  if (req.query.status) where.status = String(req.query.status);
  const maps = await prisma.externalResourceMap.findMany({
    where,
    include: { connectorProfile: true, organizationUnit: true, fileSource: true, fileInventoryItem: true, businessArtifact: true },
    orderBy: { updatedAt: "desc" },
  });
  res.json({ externalResourceMaps: maps });
});

dataHubRouter.post("/external-resource-maps", async (req, res) => {
  try {
    const body = req.body ?? {};
    const connectorProfileId = String(body.connectorProfileId || "").trim();
    const externalId = String(body.externalId || "").trim();
    const displayName = String(body.displayName || "").trim();
    if (!connectorProfileId) return res.status(400).json({ error: "connectorProfileId is required." });
    if (!externalId) return res.status(400).json({ error: "externalId is required." });
    if (!displayName) return res.status(400).json({ error: "displayName is required." });
    const map = await prisma.externalResourceMap.create({
      data: {
        connectorProfileId,
        resourceType: String(body.resourceType || "FILE"),
        resourceId: body.resourceId ? String(body.resourceId) : null,
        externalId,
        externalPath: body.externalPath ? String(body.externalPath) : null,
        externalUrl: body.externalUrl ? String(body.externalUrl) : null,
        displayName,
        projectKey: body.projectKey ? String(body.projectKey) : null,
        organizationUnitId: body.organizationUnitId ? String(body.organizationUnitId) : null,
        fileSourceId: body.fileSourceId ? String(body.fileSourceId) : null,
        fileInventoryItemId: body.fileInventoryItemId ? String(body.fileInventoryItemId) : null,
        businessArtifactId: body.businessArtifactId ? String(body.businessArtifactId) : null,
        status: String(body.status || "ACTIVE"),
        metadata: body.metadata || null,
      },
    });
    res.status(201).json({ externalResourceMap: map });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create external resource map." });
  }
});

dataHubRouter.get("/external-action-catalog", async (req, res) => {
  const where: any = {};
  if (req.query.connectorProfileId) where.connectorProfileId = String(req.query.connectorProfileId);
  if (req.query.systemKey) where.systemKey = String(req.query.systemKey);
  if (req.query.actionKind) where.actionKind = String(req.query.actionKind);
  const actions = await prisma.externalActionCatalog.findMany({
    where,
    include: { connectorProfile: true },
    orderBy: [{ systemKey: "asc" }, { actionKind: "asc" }, { actionKey: "asc" }],
  });
  res.json({ externalActionCatalog: actions });
});

dataHubRouter.post("/external-action-catalog", async (req, res) => {
  try {
    const body = req.body ?? {};
    const systemKey = String(body.systemKey || "").trim();
    const actionKey = String(body.actionKey || "").trim();
    if (!systemKey) return res.status(400).json({ error: "systemKey is required." });
    if (!actionKey) return res.status(400).json({ error: "actionKey is required." });
    const action = await prisma.externalActionCatalog.upsert({
      where: { systemKey_actionKey: { systemKey, actionKey } },
      update: {
        connectorProfileId: body.connectorProfileId ? String(body.connectorProfileId) : null,
        label: String(body.label || actionKey),
        actionKind: String(body.actionKind || "WORK_OUTPUT"),
        category: String(body.category || "GENERAL"),
        description: body.description ? String(body.description) : "",
        requiredScopes: Array.isArray(body.requiredScopes) ? body.requiredScopes.map(String) : [],
        inputSchema: body.inputSchema || null,
        outputSchema: body.outputSchema || null,
        isEnabled: body.isEnabled === undefined ? true : Boolean(body.isEnabled),
        metadata: body.metadata || null,
      },
      create: {
        connectorProfileId: body.connectorProfileId ? String(body.connectorProfileId) : null,
        systemKey,
        actionKey,
        label: String(body.label || actionKey),
        actionKind: String(body.actionKind || "WORK_OUTPUT"),
        category: String(body.category || "GENERAL"),
        description: body.description ? String(body.description) : "",
        requiredScopes: Array.isArray(body.requiredScopes) ? body.requiredScopes.map(String) : [],
        inputSchema: body.inputSchema || null,
        outputSchema: body.outputSchema || null,
        isEnabled: body.isEnabled === undefined ? true : Boolean(body.isEnabled),
        metadata: body.metadata || null,
      },
    });
    res.status(201).json({ externalActionCatalog: action });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to save external action catalog item." });
  }
});

dataHubRouter.post("/external-action-catalog/seed-defaults", async (_req, res) => {
  const defaults = [
    ["m365", "sharepoint.create_folder", "Create SharePoint folder", "WORK_OUTPUT", "FILE"],
    ["m365", "sharepoint.upload_file", "Upload file to SharePoint", "WORK_OUTPUT", "FILE"],
    ["m365", "sharepoint.move_file", "Move SharePoint file", "WORK_OUTPUT", "FILE"],
    ["m365", "sharepoint.rename_file", "Rename SharePoint file", "WORK_OUTPUT", "FILE"],
    ["m365", "sharepoint.grant_access", "Grant SharePoint access", "ADMIN", "PERMISSION"],
    ["m365", "sharepoint.revoke_access", "Revoke SharePoint access", "ADMIN", "PERMISSION"],
    ["m365", "word.create_document", "Create Word document", "WORK_OUTPUT", "DOCUMENT"],
    ["m365", "word.update_document", "Update Word document", "WORK_OUTPUT", "DOCUMENT"],
    ["m365", "excel.create_workbook", "Create Excel workbook", "WORK_OUTPUT", "SPREADSHEET"],
    ["m365", "excel.update_table", "Update Excel table", "WORK_OUTPUT", "SPREADSHEET"],
    ["m365", "powerpoint.create_deck", "Create PowerPoint deck", "WORK_OUTPUT", "PRESENTATION"],
    ["m365", "outlook.send_email", "Send Outlook email", "WORK_OUTPUT", "MESSAGE"],
    ["m365", "user.create", "Create Microsoft 365 user", "ADMIN", "USER"],
    ["m365", "group.add_member", "Add Microsoft 365 group member", "ADMIN", "USER"],
    ["salesforce", "lead.create", "Create Salesforce lead", "WORK_OUTPUT", "CRM"],
    ["salesforce", "account.create", "Create Salesforce account", "WORK_OUTPUT", "CRM"],
    ["salesforce", "opportunity.update_stage", "Update opportunity stage", "WORK_OUTPUT", "CRM"],
    ["salesforce", "note.create", "Create Salesforce note", "WORK_OUTPUT", "CRM"],
    ["salesforce", "user.assign_permission_set", "Assign Salesforce permission set", "ADMIN", "PERMISSION"],
    ["powerbi", "dataset.push_rows", "Push Power BI dataset rows", "WORK_OUTPUT", "BI"],
    ["powerbi", "dataset.refresh", "Refresh Power BI dataset", "WORK_OUTPUT", "BI"],
    ["powerbi", "workspace.add_user", "Add Power BI workspace user", "ADMIN", "PERMISSION"],
  ];
  const saved = [];
  for (const [systemKey, actionKey, label, actionKind, category] of defaults) {
    saved.push(await prisma.externalActionCatalog.upsert({
      where: { systemKey_actionKey: { systemKey, actionKey } },
      update: { label, actionKind, category, isEnabled: true },
      create: { systemKey, actionKey, label, actionKind, category, description: "" },
    }));
  }
  res.json({ seeded: saved.length, externalActionCatalog: saved });
});

dataHubRouter.get("/external-action-executions", async (req, res) => {
  const where: any = {};
  if (req.query.connectorProfileId) where.connectorProfileId = String(req.query.connectorProfileId);
  if (req.query.actionKind) where.actionKind = String(req.query.actionKind);
  if (req.query.status) where.status = String(req.query.status);
  if (req.query.sessionId) where.sessionId = String(req.query.sessionId);
  const executions = await prisma.externalActionExecution.findMany({
    where,
    include: { actionCatalog: true, connectorProfile: true, requestedByAgent: true, requestedByHumanAgent: true, targetResourceMap: true },
    orderBy: { requestedAt: "desc" },
  });
  res.json({ externalActionExecutions: executions });
});

dataHubRouter.post("/external-action-executions", async (req, res) => {
  try {
    const body = req.body ?? {};
    const connectorProfileId = String(body.connectorProfileId || "").trim();
    const actionKey = String(body.actionKey || "").trim();
    if (!connectorProfileId) return res.status(400).json({ error: "connectorProfileId is required." });
    if (!actionKey) return res.status(400).json({ error: "actionKey is required." });
    const execution = await prisma.externalActionExecution.create({
      data: {
        actionCatalogId: body.actionCatalogId ? String(body.actionCatalogId) : null,
        connectorProfileId,
        requestedByAgentId: body.requestedByAgentId ? String(body.requestedByAgentId) : null,
        requestedByHumanAgentId: body.requestedByHumanAgentId ? String(body.requestedByHumanAgentId) : null,
        workflowId: body.workflowId ? String(body.workflowId) : null,
        workflowStageId: body.workflowStageId ? String(body.workflowStageId) : null,
        sessionId: body.sessionId ? String(body.sessionId) : null,
        source: String(body.source || "BOARDROOM"),
        actionKey,
        actionKind: String(body.actionKind || "WORK_OUTPUT"),
        targetResourceMapId: body.targetResourceMapId ? String(body.targetResourceMapId) : null,
        targetResourceType: body.targetResourceType ? String(body.targetResourceType) : null,
        targetResourceId: body.targetResourceId ? String(body.targetResourceId) : null,
        targetExternalId: body.targetExternalId ? String(body.targetExternalId) : null,
        status: String(body.status || "PLANNED"),
        input: body.input || null,
      },
    });
    await writeReadableTrail({ trailType: "EXTERNAL_ACTION", title: `External action queued: ${execution.actionKey}`, payload: { executionId: execution.id, actionKind: execution.actionKind, connectorProfileId } });
    res.status(201).json({ externalActionExecution: execution });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to create external action execution." });
  }
});

dataHubRouter.post("/external-action-executions/:id/mark", async (req, res) => {
  try {
    const body = req.body ?? {};
    const status = String(body.status || "COMPLETED");
    const execution = await prisma.externalActionExecution.update({
      where: { id: req.params.id },
      data: {
        status,
        output: body.output || null,
        errorMessage: body.errorMessage ? String(body.errorMessage) : null,
        startedAt: body.startedAt ? new Date(body.startedAt) : undefined,
        completedAt: status === "COMPLETED" || status === "FAILED" || status === "CANCELLED" ? new Date() : null,
      },
    });
    res.json({ externalActionExecution: execution });
  } catch (error: any) {
    res.status(400).json({ error: error.message ?? "Unable to update external action execution." });
  }
});
