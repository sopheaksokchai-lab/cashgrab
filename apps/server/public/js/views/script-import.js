import { api } from "../core/api.js";
import { state } from "../core/state.js";
import { esc, setHTML } from "../core/dom.js";

function status(message, bad = false) {
  const el = document.getElementById("scriptImportStatus");
  if (el) { el.textContent = message; el.className = "editor-status" + (bad ? " bad" : ""); }
}

function blueprint() {
  return state.scriptImport?.script || null;
}

function workflowName(script) {
  return script?.workflow?.name || script?.name || "";
}

function lineList(script) {
  return script?.lines || script?.orchestrationLines || [];
}

function previewHtml(script) {
  if (!script) return '<div class="info-box bevel-in wide">No JSON loaded yet.</div>';
  const agents = Array.isArray(script.agents) ? script.agents : [];
  const lines = Array.isArray(lineList(script)) ? lineList(script) : [];
  const rows = lines.slice(0, 12).map(line =>
    '<tr><td>' + esc(line.name || "-") + '</td><td>' + esc(line.from || line.source || line.sourceAgent || "-") + '</td><td>' + esc(line.to || line.target || line.targetAgent || "-") + '</td><td>' + esc(line.lineType || "NORMAL") + '</td><td>' + esc(line.payloadSelector || "-") + '</td></tr>'
  ).join('');
  const agentNames = agents.map(agent => esc(agent.name || agent.key || "-")).join(", ");
  return '<div class="info-box bevel-in wide"><h4>Loaded Blueprint</h4>'
    + '<p><b>File:</b> ' + esc(state.scriptImport.fileName || "selected JSON") + '</p>'
    + '<p><b>Workflow:</b> ' + esc(workflowName(script) || "-") + '</p>'
    + '<p><b>Agents:</b> ' + esc(String(agents.length)) + ' / ' + agentNames + '</p>'
    + '<p><b>Lines:</b> ' + esc(String(lines.length)) + '</p>'
    + '<div class="runsbox bevel-in"><table><thead><tr><th>Line</th><th>From</th><th>To</th><th>Type</th><th>Selector</th></tr></thead><tbody>' + (rows || '<tr><td colspan="5">No lines found.</td></tr>') + '</tbody></table></div>'
    + '</div>';
}

export function renderScriptImport() {
  const sample = '{\n'
    + '  "workflow": { "name": "Market Directory Factory", "mode": "JOB", "description": "Industry report and directory workflow" },\n'
    + '  "agents": [\n'
    + '    { "key": "macro", "name": "Macro Industry Mapper", "provider": "GOOGLE", "model": "gemini-2.5-flash", "temperature": 0.1, "maxTokens": 12000, "systemPrompt": "..." },\n'
    + '    { "key": "planner", "name": "Segment Planner", "provider": "GOOGLE", "model": "gemini-2.5-flash", "temperature": 0.1, "maxTokens": 12000, "systemPrompt": "..." }\n'
    + '  ],\n'
    + '  "lines": [\n'
    + '    { "name": "Macro to Planner", "from": "macro", "to": "planner", "lineType": "NORMAL", "payloadMode": "FULL_OUTPUT", "rule": { "operator": "ALWAYS" } }\n'
    + '  ]\n'
    + '}';
  const html = '<div class="dashboard-grid">'
    + '<div class="info-box bevel-in"><h4>Import Workflow Blueprint</h4>'
    + '<input class="editor-input" id="scriptImportFile" type="file" accept=".json,application/json">'
    + '<label class="option-row"><input type="checkbox" id="scriptReplaceLines"> Replace existing lines for this workflow</label>'
    + '<button class="mini-btn" data-action="importScriptBlueprint">Import JSON</button> '
    + '<span id="scriptImportStatus" class="editor-status">Choose a JSON file.</span>'
    + '</div>'
    + previewHtml(blueprint())
    + '<div class="info-box bevel-in wide"><h4>Expected JSON Shape</h4><pre class="session-detail bevel-in" style="white-space:pre-wrap;max-height:360px;overflow:auto">' + esc(sample) + '</pre></div>'
    + '</div>';
  setHTML("scriptImportPanel", html);
}

export async function handleScriptImportFile(input) {
  const file = input.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const script = JSON.parse(text);
    state.scriptImport = { fileName: file.name, script };
    renderScriptImport();
    status("Ready to import.");
  } catch (error) {
    state.scriptImport = { fileName: file.name, script: null };
    renderScriptImport();
    status("Invalid JSON: " + error.message, true);
  }
}

export async function importScriptBlueprint() {
  const script = blueprint();
  if (!script) {
    status("Choose a valid JSON file first.", true);
    return false;
  }
  try {
    status("Importing blueprint...");
    const replaceLines = Boolean(document.getElementById("scriptReplaceLines")?.checked);
    const result = await api.importScript({ script, replaceLines });
    state.selectedWorkflowId = result.workflow?.id || state.selectedWorkflowId;
    if (state.selectedWorkflowId) localStorage.setItem("boardroomSelectedWorkflowId", state.selectedWorkflowId);
    const nodeText = result.nodes?.length ? ", " + result.nodes.length + " nodes and " + (result.connections?.length || 0) + " connectors" : "";
    status("Imported " + result.agents.length + " agents, " + result.lines.length + " lines" + nodeText + ".");
    return true;
  } catch (error) {
    status("Import failed: " + error.message, true);
    return false;
  }
}
