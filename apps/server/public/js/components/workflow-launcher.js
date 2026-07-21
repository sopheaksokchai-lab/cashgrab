import { api } from "../core/api.js";
import { state } from "../core/state.js";
import { $, esc, colorFor, initials, prettyName } from "../core/dom.js";
import { refreshRuns } from "../views/runs.js";

let selectedWorkflowId = "";
let selectedAgentName = "";
let selectedEntryNodeId = "";
let launcherLines = [];
let launcherGraph = { model: "legacy-lines", nodes: [], connections: [], lines: [] };
let launchAttachments = [];
let launchMemory = { fileName: "", parsed: null, fields: [], selected: new Set(), payload: {} };

function setStatus(message, bad = false) {
  const el = $("#workflowLaunchStatus");
  if (!el) return;
  el.textContent = message;
  el.className = "editor-status" + (bad ? " bad" : "");
}

function workflowOptions() {
  return state.workflows.map(workflow => {
    const label = workflow.name + " / " + workflow.mode + " / " + workflow.id;
    return '<option value="' + esc(workflow.id) + '"' + (String(workflow.id) === String(selectedWorkflowId) ? " selected" : "") + ">" + esc(label) + "</option>";
  }).join("");
}

function workflowAgentNames() {
  const names = new Set();
  if (launcherGraph.model === "nodes") {
    (launcherGraph.nodes || []).forEach(node => {
      if (node.nodeType === "AGENT" && node.agentName) names.add(node.agentName);
    });
    return names;
  }
  launcherLines.forEach(line => {
    if (line.from) names.add(line.from);
    if (line.to) names.add(line.to);
  });
  return names;
}

function launchTargets() {
  if (launcherGraph.model === "nodes") {
    return (launcherGraph.nodes || [])
      .filter(node => node.nodeType === "AGENT" && node.agentName)
      .map(node => ({
        key: node.id,
        nodeId: node.id,
        nodeName: node.name || node.key || node.agentName,
        agentName: node.agentName,
        agent: state.agents.find(agent => agent.name === node.agentName) || { name: node.agentName, provider: "AGENT", status: "UNKNOWN" },
      }));
  }
  return agentsForSelectedWorkflow().map(agent => ({ key: agent.name, nodeId: "", nodeName: "", agentName: agent.name, agent }));
}

function attachmentSummary() {
  if (!launchAttachments.length) return "No files attached.";
  return launchAttachments.length + " selected: " + launchAttachments.slice(0, 5).join(", ") + (launchAttachments.length > 5 ? " ..." : "");
}

function workflowLaunchMessage() {
  const text = $("#workflowLaunchPrompt")?.value.trim() || "";
  return text + (launchAttachments.length ? "\n\nAttached references:\n" + launchAttachments.map(name => "- " + name).join("\n") : "");
}

function agentsForSelectedWorkflow() {
  const names = workflowAgentNames();
  if (!names.size) return state.agents;
  return state.agents.filter(agent => names.has(agent.name));
}

function parseJsonCandidates(text) {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const candidates = [raw];
  const fences = [...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  fences.forEach(match => { if (match[1]) candidates.push(match[1].trim()); });
  const firstObject = raw.indexOf("{");
  const lastObject = raw.lastIndexOf("}");
  if (firstObject >= 0 && lastObject > firstObject) candidates.push(raw.slice(firstObject, lastObject + 1));
  const firstArray = raw.indexOf("[");
  const lastArray = raw.lastIndexOf("]");
  if (firstArray >= 0 && lastArray > firstArray) candidates.push(raw.slice(firstArray, lastArray + 1));
  const parsed = [];
  const seen = new Set();
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      const key = JSON.stringify(value).slice(0, 500);
      if (!seen.has(key)) {
        parsed.push(value);
        seen.add(key);
      }
    } catch {
      // Keep scanning other JSON-looking regions.
    }
  }
  return parsed;
}

function valueKind(value) {
  if (Array.isArray(value)) return "array, " + value.length + " items";
  if (value && typeof value === "object") return "object, " + Object.keys(value).length + " keys";
  if (typeof value === "string") return "text, " + value.length + " chars";
  if (value === null) return "null";
  return typeof value;
}

function preferredField(name) {
  const normalized = String(name || "").toLowerCase();
  return ["matchanalysis", "matchevents", "reporttimeline", "timeline", "fixture", "matchfixture", "competition", "year"].includes(normalized);
}

function discoverFields(document) {
  if (Array.isArray(document)) return [{ name: "items", path: "$", value: document, kind: valueKind(document), recommended: true }];
  if (!document || typeof document !== "object") return [];
  return Object.entries(document).map(([name, value]) => ({
    name,
    path: "$." + name,
    value,
    kind: valueKind(value),
    recommended: preferredField(name),
  }));
}

function renderMemoryFields() {
  const summary = $("#workflowLaunchMemorySummary");
  const fields = $("#workflowLaunchMemoryFields");
  if (!summary || !fields) return;
  if (!launchMemory.fileName) {
    summary.textContent = "No memory file selected.";
    fields.innerHTML = "";
    return;
  }
  summary.textContent = launchMemory.fileName + " / " + (launchMemory.fields.length ? launchMemory.fields.length + " detected fields" : "no selectable fields found");
  fields.innerHTML = launchMemory.fields.length
    ? launchMemory.fields.map(field => '<label class="workflow-launch-memory-field"><input type="checkbox" class="workflow-memory-check" data-field-name="' + esc(field.name) + '"' + (launchMemory.selected.has(field.name) ? " checked" : "") + '><span><b>' + esc(field.name) + '</b><small>' + esc(field.kind) + '</small></span></label>').join("")
    : '<div class="workflow-launch-empty">No JSON object fields detected in this file.</div>';
}

function rebuildMemoryPayload() {
  const payload = {};
  for (const field of launchMemory.fields) {
    if (launchMemory.selected.has(field.name)) payload[field.name] = field.value;
  }
  launchMemory.payload = payload;
}

function renderAgentGrid() {
  const grid = $("#workflowLaunchAgentGrid");
  if (!grid) return;
  const targets = launchTargets();
  if (selectedEntryNodeId && !targets.some(target => target.nodeId === selectedEntryNodeId)) selectedEntryNodeId = "";
  if (!selectedAgentName || !targets.some(target => target.agentName === selectedAgentName)) {
    selectedAgentName = targets[0]?.agentName || "";
    selectedEntryNodeId = targets[0]?.nodeId || "";
  }
  grid.innerHTML = targets.length
    ? targets.map(target => {
      const agent = target.agent;
      const selected = target.nodeId ? target.nodeId === selectedEntryNodeId : target.agentName === selectedAgentName;
      const label = target.nodeName || prettyName(agent.name);
      const sub = target.nodeName ? target.agentName + " / " + agent.provider : agent.provider + " / " + agent.status;
      return '<button class="agent-choice workflow-launch-agent' + (selected ? ' selected' : '') + '" data-agent-name="' + esc(target.agentName) + '" data-node-id="' + esc(target.nodeId || "") + '"><span class="avatar bevel-in" style="background:' + colorFor(agent.name) + '">' + esc(initials(label)) + '</span><span><b>' + esc(label) + '</b><br><small>' + esc(sub) + '</small></span></button>';
    }).join("")
    : '<div class="workflow-launch-empty">No agents available for this workflow.</div>';
}

async function loadWorkflowLines(workflowId) {
  selectedWorkflowId = workflowId || state.selectedWorkflowId || state.workflows[0]?.id || "";
  if (!selectedWorkflowId) {
    launcherLines = [];
    renderAgentGrid();
    return;
  }
  const graph = await api.workflow(selectedWorkflowId);
  launcherGraph = Array.isArray(graph) ? { model: "legacy-lines", nodes: [], connections: [], lines: graph } : graph;
  launcherLines = launcherGraph.model === "nodes" ? (launcherGraph.connections || []) : (launcherGraph.lines || []);
  state.selectedWorkflowId = selectedWorkflowId;
  renderAgentGrid();
}

async function ensureLaunchData() {
  if (!state.workflows.length) state.workflows = await api.workflows();
  if (!state.agents.length) state.agents = await api.agents();
  selectedWorkflowId = state.selectedWorkflowId || state.workflows[0]?.id || "";
}

export async function openWorkflowLauncher() {
  const modal = $("#workflowLaunchBackdrop");
  const select = $("#workflowLaunchSelect");
  const prompt = $("#workflowLaunchPrompt");
  if (!modal || !select || !prompt) return;
  modal.classList.add("on");
  launchAttachments = [];
  clearWorkflowLaunchMemory();
  setStatus("Loading workflow launcher...");
  try {
    await ensureLaunchData();
    select.innerHTML = workflowOptions();
    select.value = selectedWorkflowId;
    await loadWorkflowLines(selectedWorkflowId);
    setStatus(selectedWorkflowId ? "Choose a starting agent, write the prompt, then Send Prompt." : "Create a workflow first.", !selectedWorkflowId);
    prompt.focus();
  } catch (error) {
    setStatus("Launcher failed: " + error.message, true);
  }
}

export function closeWorkflowLauncher() {
  $("#workflowLaunchBackdrop")?.classList.remove("on");
}

export async function selectWorkflowForLaunch(workflowId) {
  try {
    setStatus("Loading agents for selected workflow...");
    await loadWorkflowLines(workflowId);
    setStatus("Choose a starting agent, write the prompt, then Send Prompt.");
  } catch (error) {
    setStatus("Workflow load failed: " + error.message, true);
  }
}

export function selectWorkflowLaunchAgent(source) {
  selectedAgentName = source?.dataset?.agentName || "";
  selectedEntryNodeId = source?.dataset?.nodeId || "";
  renderAgentGrid();
}

export function addWorkflowLaunchFiles() {
  $("#workflowLaunchFileInput")?.click();
}

export function addWorkflowLaunchFolder() {
  $("#workflowLaunchFolderInput")?.click();
}

export function handleWorkflowLaunchAttachmentInput(input) {
  launchAttachments = Array.from(input.files || []).map(file => file.webkitRelativePath || file.name);
  setStatus(attachmentSummary());
}

export function chooseWorkflowLaunchMemory() {
  $("#workflowLaunchMemoryInput")?.click();
}

export function clearWorkflowLaunchMemory() {
  launchMemory = { fileName: "", parsed: null, fields: [], selected: new Set(), payload: {} };
  const input = $("#workflowLaunchMemoryInput");
  if (input) input.value = "";
  renderMemoryFields();
}

export async function handleWorkflowLaunchMemoryInput(input) {
  const file = input.files?.[0];
  if (!file) return clearWorkflowLaunchMemory();
  try {
    const text = await file.text();
    const parsed = parseJsonCandidates(text)[0] ?? null;
    const fields = discoverFields(parsed);
    const selected = new Set(fields.filter(field => field.recommended).map(field => field.name));
    if (!selected.size) fields.slice(0, 8).forEach(field => selected.add(field.name));
    launchMemory = { fileName: file.name, parsed, fields, selected, payload: {} };
    rebuildMemoryPayload();
    renderMemoryFields();
    setStatus("Memory parsed from " + file.name + ". Select the fields to send.");
  } catch (error) {
    clearWorkflowLaunchMemory();
    setStatus("Memory file could not be parsed: " + error.message, true);
  }
}

export function toggleWorkflowLaunchMemoryField(source) {
  const name = source?.dataset?.fieldName || "";
  if (!name) return;
  if (source.checked) launchMemory.selected.add(name);
  else launchMemory.selected.delete(name);
  rebuildMemoryPayload();
  renderMemoryFields();
}

function runtimeMemoryOverride() {
  rebuildMemoryPayload();
  const keys = Object.keys(launchMemory.payload || {});
  if (!keys.length) return null;
  return {
    source: "chosen_file",
    fileName: launchMemory.fileName,
    fields: keys,
    mergeMode: "replace_payload",
    payload: launchMemory.payload,
  };
}

export async function startWorkflowLaunch(agentName = "") {
  if (typeof agentName !== "string") agentName = "";
  if (!agentName) agentName = selectedAgentName;
  const message = workflowLaunchMessage().trim();
  if (!selectedWorkflowId) return setStatus("Select a workflow first.", true);
  if (!message) return setStatus("Write the workflow prompt first.", true);
  if (!agentName) return setStatus("Choose the starting agent for this workflow.", true);
  try {
    selectedAgentName = agentName;
    const memory = runtimeMemoryOverride();
    setStatus("Starting workflow from " + selectedAgentName + (memory ? " with selected memory" : "") + "...");
    const body = { message, mode: "workflow", agent: selectedAgentName, workflowId: selectedWorkflowId };
    if (selectedEntryNodeId) body.entryNodeId = selectedEntryNodeId;
    if (memory) body.runtimeMemoryOverride = memory;
    const result = await api.startSession(body);
    setStatus("Workflow started. Session " + result.sessionId.slice(0, 8) + " is now running.");
    refreshRuns();
  } catch (error) {
    setStatus("Workflow failed to start: " + error.message, true);
  }
}
