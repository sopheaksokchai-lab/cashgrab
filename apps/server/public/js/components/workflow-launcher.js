import { api } from "../core/api.js";
import { state } from "../core/state.js";
import { $, esc, colorFor, initials, prettyName } from "../core/dom.js";
import { refreshRuns } from "../views/runs.js";

let selectedWorkflowId = "";
let selectedAgentName = "";
let launcherLines = [];
let launcherGraph = { model: "legacy-lines", nodes: [], connections: [], lines: [] };
let launchAttachments = [];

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

function renderAgentGrid() {
  const grid = $("#workflowLaunchAgentGrid");
  if (!grid) return;
  const agents = agentsForSelectedWorkflow();
  if (!selectedAgentName || !agents.some(agent => agent.name === selectedAgentName)) selectedAgentName = agents[0]?.name || "";
  grid.innerHTML = agents.length
    ? agents.map(agent => '<button class="agent-choice workflow-launch-agent' + (agent.name === selectedAgentName ? ' selected' : '') + '" data-agent-name="' + esc(agent.name) + '"><span class="avatar bevel-in" style="background:' + colorFor(agent.name) + '">' + esc(initials(agent.name)) + '</span><span><b>' + esc(prettyName(agent.name)) + '</b><br><small>' + esc(agent.provider) + ' / ' + esc(agent.status) + '</small></span></button>').join("")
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

export async function startWorkflowLaunch(agentName = "") {
  if (typeof agentName !== "string") agentName = "";
  if (!agentName) agentName = selectedAgentName;
  const message = workflowLaunchMessage().trim();
  if (!selectedWorkflowId) return setStatus("Select a workflow first.", true);
  if (!message) return setStatus("Write the workflow prompt first.", true);
  if (!agentName) return setStatus("Choose the starting agent for this workflow.", true);
  try {
    selectedAgentName = agentName;
    setStatus("Starting workflow from " + selectedAgentName + "...");
    const result = await api.startSession({ message, mode: "workflow", agent: selectedAgentName, workflowId: selectedWorkflowId });
    setStatus("Workflow started. Session " + result.sessionId.slice(0, 8) + " is now running.");
    refreshRuns();
  } catch (error) {
    setStatus("Workflow failed to start: " + error.message, true);
  }
}
