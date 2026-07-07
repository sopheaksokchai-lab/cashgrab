import { Router } from "express";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const dataHubRouter = Router();

type ConnectorStatus = "PLANNED" | "READY_FOR_CONFIG" | "CONFIGURED" | "NEEDS_ATTENTION";

interface DataHubConnector {
  id: string;
  name: string;
  group: "Microsoft Office" | "CRM" | "Business Intelligence" | "On-Prem" | "Human Agents";
  lane: "cloud" | "local" | "on-prem" | "hybrid";
  status: ConnectorStatus;
  description: string;
  extracts: string[];
  requiredInputs: string[];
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
  },
];

function dataRoot() {
  return resolve(process.env.BOARDROOM_DATA_DIR || join(process.cwd(), "boardroom-data"));
}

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
  return JSON.parse(text) as DataHubConnector[];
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
  const payload = {
    connectorId: connector.id,
    connectorName: connector.name,
    action,
    status: connector.status === "CONFIGURED" ? "READY_TO_IMPLEMENT_LIVE_HANDLER" : "PENDING_CONNECTION_INPUT",
    message: connector.status === "CONFIGURED"
      ? "Connector configuration exists. Live handler is not enabled in this build."
      : "Connector framework exists. Add connection details before live sync.",
    timestamp: now.toISOString(),
  };
  await writeFile(file, JSON.stringify(payload, null, 2), "utf8");
  return { ...payload, logFile: file };
}

dataHubRouter.get("/overview", async (_req, res) => {
  const [folders, connectors] = await Promise.all([folderSnapshot(), readConnectors()]);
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
    updatedAt: new Date().toISOString(),
  };
  await writeConnectors(connectors);
  res.json({ connector: connectors[index] });
});

dataHubRouter.post("/connectors/:id/test", async (req, res) => {
  const connector = (await readConnectors()).find(item => item.id === req.params.id);
  if (!connector) return res.status(404).json({ error: "Connector not found." });
  res.json(await writeSyncLog(connector, "test"));
});

dataHubRouter.post("/connectors/:id/sync", async (req, res) => {
  const connector = (await readConnectors()).find(item => item.id === req.params.id);
  if (!connector) return res.status(404).json({ error: "Connector not found." });
  res.json(await writeSyncLog(connector, "sync"));
});
