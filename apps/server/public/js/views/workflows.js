import { api } from "../core/api.js";
import { state } from "../core/state.js";
import { colorFor, esc, initials, prettyName, setHTML } from "../core/dom.js";
import { renderWorkflowInto, drawWorkflowLines, ruleLabel } from "../components/workflow-graph.js";
export { drawWorkflowLines, renderWorkflowInto };

let selectedLineId = "";
let selectedNodeId = "";
let selectedConnectionId = "";

const RULE_FIELDS = ["", "status", "approve", "confidence", "raw", "content", "message", "result", "files", "artifacts", "success", "error"];
const RULE_OPERATORS = ["ALWAYS", "EQUALS", "GREATER_THAN", "CONTAINS"];
const RULE_VALUES = ["", "ANY_OUTPUT", "SPLIT", "MERGED", "COMPLETE", "APPROVED", "REJECTED", "READY_FOR_REVIEW", "CODE_TASK", "SUPPORT_TASK", "USER_INPUT", "UNKNOWN", "SUCCESS", "FAILED", "true", "false"];
const LINE_TYPES = ["NORMAL", "SPLIT", "MERGE", "HUMAN_WAIT", "RETRY", "FALLBACK"];
const NODE_TYPES = ["AGENT", "HUMAN", "SPLIT", "MERGE", "INTEGRATION", "TOOL", "CONDITION"];
const PAYLOAD_MODE_OPTIONS = [
  ["FULL_OUTPUT", "Full previous output"],
  ["SELECT_PATH", "Selected field"],
  ["TEMPLATE", "Template"],
  ["WAKE_ONLY", "Wake only"]
];
const MERGE_STRATEGIES = ["WAIT_FOR_ALL", "WAIT_FOR_ANY", "WAIT_FOR_N"];
const ARTIFACT_OPERATIONS = ["", "EXTRACT_ROWS_CSV", "MERGE_ROWS_CSV", "RENDER_REPORT_PDF"];
const ARTIFACT_INPUT_TYPES = ["", "AUTO", "CSV_BLOCKS", "JSON_ARRAY", "TEXT"];
const ARTIFACT_SCHEMAS = ["", "market_directory", "custom"];
const TRIGGER_TYPES = ["MANUAL", "TELEGRAM", "WEBHOOK", "UPLOAD_COMPLETE", "RANDOM_INTERVAL", "SCHEDULED"];
const MEMORY_RECIPES = [
  ["", "none"],
  ["PLAY_BY_PLAY_TIMELINE", "Use MatchEvents"],
  ["REPORT_TIMELINE", "Use MatchAnalysis"],
  ["BOTH_TIMELINES", "Use MatchEvents + MatchAnalysis"],
  ["SOURCES", "Use Sources"],
  ["FORMATIONS", "Use Formation Data"],
  ["CUSTOM", "Custom Field Names"]
];
const MEMORY_SOURCES = [
  ["", "none"],
  ["previous_node", "previous node"],
  ["upstream_nodes", "all upstream nodes"],
  ["specific_nodes", "specific node"],
  ["current_session", "whole current run"],
  ["incoming_payload", "incoming payload only"]
];
const MEMORY_MERGES = [
  ["", "none"],
  ["concat_arrays", "merge into one list"],
  ["group_by_field", "keep grouped by field"],
  ["first", "first match only"]
];
const MEMORY_DEDUPE = [
  ["", "none"],
  ["timeline", "MatchEvents duplicates"],
  ["report_timeline", "MatchAnalysis duplicates"],
  ["both_timelines", "MatchEvents + MatchAnalysis duplicates"],
  ["hash_object", "exact object duplicates"]
];
const MEMORY_INPUT_MODES = [
  ["", "default"],
  ["memory_only", "selected memory only"]
];

function optionTags(values, selected) {
  const current = selected === undefined || selected === null ? "" : String(selected);
  const allValues = current && !values.includes(current) ? [current, ...values] : values;
  return allValues.map(value => '<option value="' + esc(value) + '"' + (String(value) === current ? ' selected' : '') + '>' + esc(value || 'none') + '</option>').join('');
}

function selectInput(id, values, selected, optional = false) {
  return '<select class="editor-input' + (optional ? ' optional-param' : '') + '" id="' + id + '">' + optionTags(values, selected) + '</select>';
}

function selectPairs(id, pairs, selected, optional = false) {
  const current = selected === undefined || selected === null ? "" : String(selected);
  return '<select class="editor-input' + (optional ? ' optional-param' : '') + '" id="' + id + '">' + pairs.map(pair => '<option value="' + esc(pair[0]) + '"' + (String(pair[0]) === current ? ' selected' : '') + '>' + esc(pair[1]) + '</option>').join('') + '</select>';
}

function currentWorkflow() {
  return state.workflows.find(workflow => String(workflow.id) === String(state.selectedWorkflowId)) || state.workflows[0] || null;
}

function workflowOptions() {
  return state.workflows.map(workflow => '<option value="' + esc(workflow.id) + '"' + (String(workflow.id) === String(state.selectedWorkflowId) ? ' selected' : '') + '>' + esc(workflow.name + ' / ' + workflow.mode) + '</option>').join('');
}

function agentOptions(selected) {
  return '<option value="">auto entry agent</option>' + state.agents.map(agent => '<option value="' + esc(agent.id) + '"' + (String(agent.id) === String(selected) ? ' selected' : '') + '>' + esc(prettyName(agent.name)) + '</option>').join('');
}

function humanOptions(selected) {
  const humans = state.humanAgents || [];
  return '<option value="">any human / unassigned</option>' + humans.map(human => {
    const label = human.displayName + (human.roleTitle ? ' / ' + human.roleTitle : '') + (human.email ? ' / ' + human.email : '');
    return '<option value="' + esc(human.id) + '"' + (String(human.id) === String(selected) ? ' selected' : '') + '>' + esc(label) + '</option>';
  }).join('');
}

function toolOptions(selected) {
  const current = selected === undefined || selected === null ? "" : String(selected);
  const tools = state.tools || [];
  const known = new Set(tools.map(tool => String(tool.id)));
  const custom = current && !known.has(current)
    ? '<option value="' + esc(current) + '" selected>' + esc(current + ' / current custom id') + '</option>'
    : '';
  return '<option value="">none / choose tool</option>' + custom + tools.map(tool => {
    const label = (tool.label || tool.id) + ' / ' + tool.id;
    return '<option value="' + esc(tool.id) + '"' + (String(tool.id) === current ? ' selected' : '') + ' title="' + esc(tool.description || '') + '">' + esc(label) + '</option>';
  }).join('');
}

function nodeTypeOptions(selected) {
  return NODE_TYPES.map(type => '<option value="' + type + '"' + (type === selected ? ' selected' : '') + '>' + type + '</option>').join('');
}

function nodeOptions(selected) {
  const nodes = state.workflowGraph?.nodes || [];
  return nodes.map(node => '<option value="' + esc(node.id) + '"' + (String(node.id) === String(selected) ? ' selected' : '') + '>' + esc(node.name + ' / ' + node.nodeType) + '</option>').join('');
}

function optionalNodeOptions(selected) {
  return '<option value="">choose when source is specific node</option>' + nodeOptions(selected);
}

function selectedNode() {
  const nodes = state.workflowGraph?.nodes || [];
  if (!selectedNodeId) return null;
  return nodes.find(node => String(node.id) === String(selectedNodeId)) || null;
}

function selectedConnection() {
  const connections = state.workflowGraph?.connections || [];
  if (!selectedConnectionId) return null;
  return connections.find(connection => String(connection.id) === String(selectedConnectionId)) || null;
}

function agentById(agentId) {
  return (state.agents || []).find(agent => String(agent.id) === String(agentId)) || null;
}

function nodeKeyFromName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function defaultAgentNodeName(agentId, excludeNodeId = '') {
  const agent = agentById(agentId);
  const base = agent?.name || '';
  if (!base) return '';
  const existing = new Set((state.workflowGraph?.nodes || [])
    .filter(node => String(node.id) !== String(excludeNodeId || ''))
    .map(node => String(node.name || '')));
  if (!existing.has(base)) return base;
  for (let index = 2; index < 10000; index += 1) {
    const candidate = base + index;
    if (!existing.has(candidate)) return candidate;
  }
  return base + Date.now();
}

function findConnectionByNodes(sourceNodeId, targetNodeId) {
  const connections = state.workflowGraph?.connections || [];
  return connections.find(connection =>
    String(connection.sourceNodeId) === String(sourceNodeId)
    && String(connection.targetNodeId) === String(targetNodeId)
  ) || null;
}

function nextConnectionPriority() {
  const priorities = (state.workflowGraph?.connections || []).map(connection => Number(connection.priority || 0));
  return Math.max(0, ...priorities) + 1;
}

function toolLabel(id) {
  if (!id) return "";
  const tool = (state.tools || []).find(item => String(item.id) === String(id));
  return tool ? tool.label : id;
}

function agentIdForName(name) {
  return state.agents.find(agent => agent.name === name)?.id || '';
}

function selectedLine() {
  if (!selectedLineId) return null;
  return state.workflowLines.find((line, index) => String(line.id || index) === String(selectedLineId)) || null;
}

function markWorkflowNoneControls() {
  document.querySelectorAll('#workflowLineTable .optional-param, #workflowTriggerPanel .optional-param').forEach(el => {
    const value = el.value === undefined || el.value === null ? '' : String(el.value).trim();
    el.classList.toggle('is-none', value === '');
  });
}

export function syncWorkflowOptionalDisplays() { markWorkflowNoneControls(); }

function firstRule(line) {
  const raw = line?.rule || {};
  return Array.isArray(raw) ? (raw[0] || {}) : raw;
}

function parseConditionValue(value, operator) {
  if (operator === 'ALWAYS') return 'ANY_OUTPUT';
  const trimmed = String(value ?? '').trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (operator === 'GREATER_THAN' && trimmed !== '') {
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) ? numeric : trimmed;
  }
  return trimmed;
}

function conditionValueToEditor(value) {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function setLineStatus(message, bad = false) {
  const el = document.getElementById('lineEditorStatus');
  if (el) {
    el.textContent = message;
    el.className = 'editor-status' + (bad ? ' bad' : '');
  }
}

function setWorkflowStatus(message, bad = false) {
  const el = document.getElementById('workflowEditorStatus');
  if (el) {
    el.textContent = message;
    el.className = 'editor-status' + (bad ? ' bad' : '');
  }
}

function getValue(id) {
  return document.getElementById(id)?.value ?? '';
}

function blankToNull(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text ? text : null;
}

function setWorkflowGraph(graph) {
  if (Array.isArray(graph)) {
    state.workflowGraph = { model: 'legacy-lines', nodes: [], connections: [], lines: graph };
  } else {
    const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const connections = Array.isArray(graph?.connections) ? graph.connections : [];
    const lines = Array.isArray(graph?.lines) ? graph.lines : [];
    const model = graph?.model === 'nodes' || (graph?.model !== 'legacy-lines' && (nodes.length || connections.length))
      ? 'nodes'
      : 'legacy-lines';
    state.workflowGraph = { ...(graph || {}), model, nodes, connections, lines };
  }
  state.workflowLines = state.workflowGraph.model === 'nodes'
    ? (state.workflowGraph.connections || []).map(connection => ({ ...connection, lineType: 'CONNECTOR' }))
    : (state.workflowGraph.lines || []);
}

export function renderWorkflowCanvases() {
  renderWorkflowInto('workflowCanvas');
  renderWorkflowInto('workflowCanvasLarge');
}

function renderWorkflowSwitcher() {
  const workflow = currentWorkflow();
  const selectedName = workflow ? workflow.name : 'No workflow selected';
  const modelLabel = state.workflowGraph?.model === 'nodes' ? 'NODE MODEL' : 'LEGACY LINES';
  const workingDirectory = workflow?.workingDirectory || '';
  return '<div class="workflow-switcher bevel-in">'
    + '<div class="workflow-active"><b>Current Workflow</b><select class="editor-input" id="workflowSelect">' + workflowOptions() + '</select><span>' + esc(selectedName) + '</span><span class="workflow-model-badge">' + esc(modelLabel) + '</span></div>'
    + '<div class="workflow-create"><input class="editor-input" id="workflowWorkingDirectory" value="' + esc(workingDirectory) + '" placeholder="Workflow working directory"><button class="mini-btn" data-action="chooseWorkflowWorkingDirectory" title="Select folder">+</button><button class="mini-btn" data-action="saveWorkflowWorkingDirectory">Save Folder</button></div>'
    + '<div class="workflow-create"><input class="editor-input" id="newWorkflowName" placeholder="New workflow name"><select class="editor-input" id="newWorkflowMode"><option value="JOB">JOB</option><option value="FACTORY">FACTORY</option></select><button class="mini-btn" data-action="createWorkflowConfig">Create Workflow</button><button class="mini-btn danger" data-action="deleteWorkflowConfig">Delete Workflow</button><span id="workflowEditorStatus" class="editor-status">' + (workflow ? 'Workflow ready.' : 'Create or seed a workflow first.') + '</span></div>'
    + '</div>';
}

export function renderWorkflowTable() {
  if (!state.selectedWorkflowId && state.workflows[0]) state.selectedWorkflowId = state.workflows[0].id;
  if (state.workflowGraph?.model === 'nodes') {
    renderNodeWorkflowTable();
    return;
  }
  if (selectedLineId && !state.workflowLines.some(line => String(line.id) === String(selectedLineId))) selectedLineId = '';
  if (!selectedLineId && state.workflowLines[0]) selectedLineId = state.workflowLines[0].id || '0';

  const lineOptions = '<option value="">New workflow line draft</option>' + state.workflowLines.map((line, index) => {
    const behavior = line.lineType || 'NORMAL';
    return '<option value="' + esc(line.id || index) + '"' + (String(line.id || index) === String(selectedLineId) ? ' selected' : '') + '>' + esc('[' + behavior + '] ' + line.from + ' -> ' + ruleLabel(line.rule, line.name) + ' -> ' + line.to) + '</option>';
  }).join('');
  const lineCountText = state.workflowLines.length + ' line' + (state.workflowLines.length === 1 ? '' : 's') + ' in selected workflow.';

  setHTML('workflowLineTable', renderWorkflowSwitcher()
    + '<div class="editor-grid"><div class="editor-list bevel-in"><div class="workflow-section-title">Workflow Lines</div><select class="editor-select" id="lineEditorSelect">' + lineOptions + '</select><button class="mini-btn" data-action="newLineDraft">New Line Draft</button><button class="mini-btn" data-action="validateWorkflow">Validate Graph</button><div class="editor-status">' + esc(lineCountText) + '</div></div>'
    + '<div class="editor-form bevel-in">'
    + '<label>Name<input class="editor-input optional-param" id="lineName"></label>'
    + '<label>Source Agent<select class="editor-input" id="lineSource"></select></label>'
    + '<label>Target Agent<select class="editor-input" id="lineTarget"></select></label>'
    + '<label>Line Behavior' + selectInput('lineType', LINE_TYPES, 'NORMAL') + '</label>'
    + '<label>Rule Field' + selectInput('lineRuleField', RULE_FIELDS, '', true) + '</label>'
    + '<label>Operator' + selectInput('lineRuleOperator', RULE_OPERATORS, 'ALWAYS') + '</label>'
    + '<label>Rule Value' + selectInput('lineRuleValue', RULE_VALUES, '') + '</label>'
    + '<label>Priority<input class="editor-input" id="linePriority" type="number" min="0" value="0"></label>'
    + '<label>Payload Mode' + selectPairs('payloadMode', PAYLOAD_MODE_OPTIONS, 'FULL_OUTPUT') + '</label>'
    + '<label>Payload Selector<input class="editor-input optional-param" id="payloadSelector" placeholder="movementCommand, aeSnapshot"></label>'
    + '<label>Payload Template<input class="editor-input optional-param" id="payloadTemplate" placeholder="Write from {{tasks.script}}"></label>'
    + '<label>Split Group<input class="editor-input optional-param" id="splitGroup" placeholder="industry_segments: same value distributes across targets"></label>'
    + '<label>Merge Group<input class="editor-input optional-param" id="mergeGroup" placeholder="same as split group"></label>'
    + '<label>Merge Strategy' + selectInput('mergeStrategy', ['', ...MERGE_STRATEGIES], '', true) + '</label>'
    + '<label>Required Count<input class="editor-input optional-param" id="requiredCount" type="number" min="0" placeholder="blank = all split items"></label>'
    + '<label>Artifact Operation' + selectInput('artifactOperation', ARTIFACT_OPERATIONS, '', true) + '</label>'
    + '<label>Artifact Input' + selectInput('artifactInputType', ARTIFACT_INPUT_TYPES, '', true) + '</label>'
    + '<label>Artifact Schema' + selectInput('artifactSchema', ARTIFACT_SCHEMAS, '', true) + '</label>'
    + '<label>Output Formats<input class="editor-input optional-param" id="artifactOutputFormats" placeholder="csv"></label>'
    + '<label>Dedupe Keys<input class="editor-input optional-param" id="artifactDedupeKeys" placeholder="company_name, website"></label>'
    + '<label>Artifact File Name<input class="editor-input optional-param" id="artifactFileName" placeholder="market-directory.csv"></label>'
    + '<label>Retry Limit<input class="editor-input optional-param" id="retryLimit" type="number" min="0" placeholder="3"></label>'
    + '<label>Retry Prompt<input class="editor-input optional-param" id="retryPrompt" placeholder="Fix previous output because {{reasons}}"></label>'
    + '<label>Fallback Order<input class="editor-input optional-param" id="fallbackOrder" type="number" min="0" placeholder="99"></label>'
    + '<label>Human Assignee<select class="editor-input optional-param" id="humanAssigneeId"></select></label>'
    + '<label class="wide">Human Instructions<textarea class="editor-textarea optional-param" id="humanInstructions" placeholder="Tell the human what to approve, review, or answer before the next AI worker continues."></textarea></label>'
    + '<label>Active<select class="editor-input" id="lineActive"><option value="true">true</option><option value="false">false</option></select></label>'
    + '<label>Loop Closing<select class="editor-input" id="lineLoopClosing"><option value="false">false</option><option value="true">true</option></select></label>'
    + '<div class="editor-actions wide"><button class="mini-btn" data-action="saveLineConfig">Save Line</button><button class="mini-btn" data-action="createLineConfig">Create As New</button><button class="mini-btn danger" data-action="deleteLineConfig">Delete Line</button><span id="lineEditorStatus" class="editor-status">Ready.</span></div>'
    + '</div></div>');
  fillLineEditor(selectedLineId);
  renderWorkflowTriggers();
  renderFactoryStatus();
}

function renderNodeWorkflowTable() {
  const graph = state.workflowGraph || { nodes: [], connections: [] };
  const nodes = graph.nodes || [];
  const connections = graph.connections || [];
  if (selectedNodeId && !nodes.some(node => String(node.id) === String(selectedNodeId))) selectedNodeId = '';
  if (selectedConnectionId && !connections.some(connection => String(connection.id) === String(selectedConnectionId))) selectedConnectionId = '';
  const nodeRows = nodes.length ? nodes.map(node => {
    const selected = String(node.id) === String(selectedNodeId);
    return '<tr class="' + (selected ? 'selected-row' : '') + '" style="cursor:pointer;' + (selected ? 'background:rgba(255,230,109,0.16);outline:1px solid #ffe66d;' : '') + '" data-action="selectWorkflowNode" data-node-id="' + esc(node.id) + '"><td>' + esc(node.name) + '</td><td>' + esc(node.nodeType) + '</td><td>' + esc(node.agentName || node.humanName || toolLabel(node.connectorId) || '-') + '</td><td>' + (node.isEntry ? 'yes' : 'no') + '</td><td><button class="mini-btn danger" data-action="deleteWorkflowNode" data-node-id="' + esc(node.id) + '">Delete</button></td></tr>';
  }).join('') : '<tr><td colspan="5">No workflow nodes yet.</td></tr>';
  const connectionRows = connections.length ? connections.map(connection => {
    const selected = String(connection.id) === String(selectedConnectionId);
    return '<tr class="' + (selected ? 'selected-row selected-connection-row' : '') + '" style="cursor:pointer;' + (selected ? 'background:rgba(255,230,109,0.16);outline:1px solid #ffe66d;' : '') + '" data-action="selectWorkflowConnection" data-connection-id="' + esc(connection.id) + '"><td>' + esc(connection.name) + '</td><td>' + esc(connection.from) + '</td><td>' + esc(connection.to) + '</td><td>' + esc(ruleLabel(connection.rule, 'ANY OUTPUT')) + '</td><td><button class="mini-btn danger" data-action="deleteWorkflowConnection" data-connection-id="' + esc(connection.id) + '">Delete</button></td></tr>';
  }).join('') : '<tr><td colspan="5">No workflow connections yet.</td></tr>';

  setHTML('workflowLineTable', renderWorkflowSwitcher()
    + '<div class="editor-grid node-editor-grid">'
    + '<div class="editor-list bevel-in"><div class="workflow-section-title">Workflow Nodes</div><div class="runsbox bevel-in"><table><thead><tr><th>Name</th><th>Type</th><th>Backed By</th><th>Entry</th><th></th></tr></thead><tbody>' + nodeRows + '</tbody></table></div></div>'
    + '<div class="editor-form bevel-in">'
    + '<div class="workflow-section-title wide">' + (selectedNodeId ? 'Edit Node' : 'Create Node') + '</div>'
    + '<label>Name<input class="editor-input" id="nodeName" placeholder="Human Review: Accuracy"></label>'
    + '<label>Key<input class="editor-input" id="nodeKey" placeholder="human_review_accuracy"></label>'
    + '<label>Node Type<select class="editor-input" id="nodeType">' + nodeTypeOptions('AGENT') + '</select></label>'
    + '<label>Agent<select class="editor-input optional-param" id="nodeAgent">' + agentOptions('') + '</select></label>'
    + '<label>Human<select class="editor-input optional-param" id="nodeHuman">' + humanOptions('') + '</select></label>'
    + '<label>Connector / Tool ID<select class="editor-input optional-param" id="nodeConnectorId">' + toolOptions('') + '</select></label>'
    + '<label>Entry<select class="editor-input" id="nodeIsEntry"><option value="false">false</option><option value="true">true</option></select></label>'
    + '<div class="workflow-section-title wide">Memory Recipe</div>'
    + '<label>Collect' + selectPairs('nodeMemoryRecipe', MEMORY_RECIPES, '', true) + '</label>'
    + '<label>From' + selectPairs('nodeMemorySource', MEMORY_SOURCES, '', true) + '</label>'
    + '<label>Specific Node<select class="editor-input optional-param" id="nodeMemorySourceNode">' + optionalNodeOptions('') + '</select></label>'
    + '<label>Only Earlier Outputs<select class="editor-input optional-param" id="nodeMemoryBeforeTask"><option value="">none</option><option value="true">true</option><option value="false">false</option></select></label>'
    + '<label>Node Input' + selectPairs('nodeMemoryInputMode', MEMORY_INPUT_MODES, '', true) + '</label>'
    + '<label>Combine' + selectPairs('nodeMemoryMerge', MEMORY_MERGES, '', true) + '</label>'
    + '<label>Duplicates' + selectPairs('nodeMemoryDedupe', MEMORY_DEDUPE, '', true) + '</label>'
    + '<label>Output Name<input class="editor-input optional-param" id="nodeMemoryOutputKey" placeholder="MatchAnalysis, MatchEvents, researchContext"></label>'
    + '<label>Custom Fields<input class="editor-input optional-param" id="nodeMemoryCustomFields" placeholder="MatchAnalysis, MatchEvents"></label>'
    + '<label>Include Source<select class="editor-input optional-param" id="nodeMemoryIncludeSource"><option value="">none</option><option value="true">true</option><option value="false">false</option></select></label>'
    + '<details class="wide"><summary>Advanced Input Builder JSON</summary><textarea class="editor-textarea optional-param" id="nodeInputBuilder" placeholder="Optional. Used only when Memory Recipe is none."></textarea></details>'
    + '<label class="wide">Config JSON<textarea class="editor-textarea optional-param" id="nodeConfig" placeholder="{ &quot;action&quot;: &quot;create_row&quot; }"></textarea></label>'
    + '<div class="editor-actions wide"><button class="mini-btn" data-action="newWorkflowNodeDraft">New Node Draft</button><button class="mini-btn" data-action="createWorkflowNode">Create Node</button><button class="mini-btn" data-action="saveWorkflowNode">Save Node</button><button class="mini-btn danger" data-action="deleteSelectedWorkflowNode">Delete Selected Node</button><span id="nodeEditorStatus" class="editor-status">Node model ready.</span></div>'
    + '</div>'
    + '<div class="editor-list bevel-in"><div class="workflow-section-title">Connectors</div><div class="runsbox bevel-in"><table><thead><tr><th>Name</th><th>Source</th><th>Target</th><th>Rule</th><th></th></tr></thead><tbody>' + connectionRows + '</tbody></table></div></div>'
    + '<div class="editor-form bevel-in">'
    + '<div class="workflow-section-title wide">' + (selectedConnectionId ? 'Edit Connector' : 'Create Connector') + '</div>'
    + '<label>Name<input class="editor-input optional-param" id="connectionName" placeholder="research-to-split"></label>'
    + '<label>Source Node<select class="editor-input" id="connectionSource">' + nodeOptions('') + '</select></label>'
    + '<label>Target Node<select class="editor-input" id="connectionTarget">' + nodeOptions('') + '</select></label>'
    + '<label>Rule Field<input class="editor-input optional-param" id="connectionRuleField" placeholder="approve, status, confidence"></label>'
    + '<label>Operator' + selectInput('connectionRuleOperator', RULE_OPERATORS, 'ALWAYS') + '</label>'
    + '<label>Rule Value<input class="editor-input optional-param" id="connectionRuleValue" placeholder="false, true, COMPLETE"></label>'
    + '<label>Payload Mode' + selectPairs('connectionPayloadMode', PAYLOAD_MODE_OPTIONS, 'FULL_OUTPUT') + '</label>'
    + '<label>Payload Selector<input class="editor-input optional-param" id="connectionPayloadSelector" placeholder="movementCommand, aeSnapshot"></label>'
    + '<label>Payload Template<input class="editor-input optional-param" id="connectionPayloadTemplate" placeholder="Fix this script using {{diff}}"></label>'
    + '<label>Priority<input class="editor-input" id="connectionPriority" type="number" min="0" value="1"></label>'
    + '<label>Active<select class="editor-input" id="connectionActive"><option value="true">true</option><option value="false">false</option></select></label>'
    + '<label>Loop Closing<select class="editor-input" id="connectionLoopClosing"><option value="false">false</option><option value="true">true</option></select></label>'
    + '<label class="wide">Config JSON<textarea class="editor-textarea optional-param" id="connectionConfig" placeholder="{ &quot;allowEmptySelection&quot;: true }"></textarea></label>'
    + '<div class="editor-actions wide"><button class="mini-btn" data-action="newWorkflowConnectionDraft">New Connector Draft</button><button class="mini-btn" data-action="createWorkflowConnection">Create Connector</button><button class="mini-btn" data-action="saveWorkflowConnection">Save Connector</button><button class="mini-btn" data-action="validateWorkflow">Validate Graph</button><span id="connectionEditorStatus" class="editor-status">Connectors are routing only.</span></div>'
    + '</div>'
    + '</div>');
  fillNodeEditor(selectedNodeId);
  fillConnectionEditor(selectedConnectionId);
  renderWorkflowTriggers();
  renderFactoryStatus();
}

function triggerTypeOptions(selected) {
  return TRIGGER_TYPES.map(type => '<option value="' + type + '"' + (type === selected ? ' selected' : '') + '>' + type + '</option>').join('');
}

function triggerRows() {
  const triggers = state.workflowTriggers || [];
  if (!triggers.length) return '<tr><td colspan="7">No triggers configured for this workflow.</td></tr>';
  return triggers.map(trigger => '<tr><td>' + esc(trigger.label) + '</td><td>' + esc(trigger.type) + '</td><td>' + esc(trigger.status) + '</td><td>' + esc(trigger.nextRunAt ? new Date(trigger.nextRunAt).toLocaleString() : '-') + '</td><td>' + esc(trigger.lastRunAt ? new Date(trigger.lastRunAt).toLocaleString() : '-') + '</td><td><code>' + esc(trigger.id.slice(0, 8)) + '</code></td><td><button class="mini-btn" data-action="fireWorkflowTrigger" data-trigger-id="' + esc(trigger.id) + '">Fire</button><button class="mini-btn danger" data-action="deleteWorkflowTrigger" data-trigger-id="' + esc(trigger.id) + '">Delete</button></td></tr>').join('');
}

export function renderWorkflowTriggers() {
  const html = '<div class="panel-inline bevel-in"><div class="workflow-section-title">Workflow Triggers</div>'
    + '<div class="runsbox bevel-in"><table><thead><tr><th>Label</th><th>Type</th><th>Status</th><th>Next Run</th><th>Last Run</th><th>ID</th><th></th></tr></thead><tbody>' + triggerRows() + '</tbody></table></div>'
    + '<div class="editor-form trigger-form">'
    + '<label>Label<input class="editor-input" id="triggerLabel" placeholder="Telegram TikTok Factory"></label>'
    + '<label>Type<select class="editor-input" id="triggerType">' + triggerTypeOptions('MANUAL') + '</select></label>'
    + '<label>Status<select class="editor-input" id="triggerStatus"><option value="DISABLED">DISABLED</option><option value="ENABLED">ENABLED</option></select></label>'
    + '<label>Entry Agent<select class="editor-input optional-param" id="triggerEntryAgent">' + agentOptions('') + '</select></label>'
    + '<label class="wide">Prompt Template<textarea class="editor-textarea optional-param" id="triggerPrompt" placeholder="{{message}} or {{payload}}"></textarea></label>'
    + '<label>Min Minutes<input class="editor-input optional-param" id="triggerMinMinutes" type="number" min="1" placeholder="120"></label>'
    + '<label>Max Minutes<input class="editor-input optional-param" id="triggerMaxMinutes" type="number" min="1" placeholder="240"></label>'
    + '<label class="wide">Config JSON<textarea class="editor-textarea optional-param" id="triggerConfig" placeholder="{ &quot;secret&quot;: &quot;optional-webhook-secret&quot; }"></textarea></label>'
    + '<div class="editor-actions wide"><button class="mini-btn" data-action="createWorkflowTrigger">Create Trigger</button><span id="triggerEditorStatus" class="editor-status">Ready.</span></div>'
    + '</div></div>';
  setHTML('workflowTriggerPanel', html);
  markWorkflowNoneControls();
}

export function renderFactoryStatus() {
  const status = state.factoryStatus;
  const html = '<div class="panel-inline bevel-in"><div class="workflow-section-title">Factory Status</div>'
    + '<div class="dashboard-grid">'
    + '<div class="info-box bevel-in"><h4>Active Runs</h4><p>' + esc(status?.activeRuns ?? '-') + '</p></div>'
    + '<div class="info-box bevel-in"><h4>Runtime Lanes</h4><p>' + esc(status?.activeLeases ?? '-') + '</p></div>'
    + '<div class="info-box bevel-in"><h4>Triggers</h4><p>' + esc(status?.enabledTriggers ?? '-') + ' enabled</p></div>'
    + '<div class="info-box bevel-in"><h4>LLM Queue</h4><p>Queued: ' + esc(status?.llmQueue?.queued ?? '-') + ' / Waiting: ' + esc(status?.llmQueue?.waitingForProviderCapacity ?? '-') + ' / Running: ' + esc(status?.llmQueue?.running ?? '-') + '</p></div>'
    + '</div></div>';
  setHTML('factoryStatusPanel', html);
}

function triggerStatus(message, bad = false) {
  const el = document.getElementById('triggerEditorStatus');
  if (el) { el.textContent = message; el.className = 'editor-status' + (bad ? ' bad' : ''); }
}

function triggerConfig() {
  const raw = getValue('triggerConfig').trim();
  const config = raw ? JSON.parse(raw) : {};
  const minMinutes = blankToNull(getValue('triggerMinMinutes'));
  const maxMinutes = blankToNull(getValue('triggerMaxMinutes'));
  if (minMinutes) config.minMinutes = Number(minMinutes);
  if (maxMinutes) config.maxMinutes = Number(maxMinutes);
  return config;
}

export async function createWorkflowTrigger() {
  if (!state.selectedWorkflowId) return triggerStatus('Select a workflow first.', true);
  try {
    triggerStatus('Creating trigger...');
    await api.createTrigger({
      workflowId: state.selectedWorkflowId,
      label: getValue('triggerLabel').trim(),
      type: getValue('triggerType') || 'MANUAL',
      status: getValue('triggerStatus') || 'DISABLED',
      entryAgentId: blankToNull(getValue('triggerEntryAgent')),
      promptTemplate: getValue('triggerPrompt'),
      config: triggerConfig()
    });
    state.workflowTriggers = (await api.triggers(state.selectedWorkflowId)).triggers || [];
    renderWorkflowTriggers();
  } catch (error) {
    triggerStatus('Create failed: ' + error.message, true);
  }
}

export async function deleteWorkflowTrigger(source) {
  const id = source?.dataset?.triggerId;
  if (!id || !confirm('Delete trigger?')) return;
  await api.deleteTrigger(id);
  state.workflowTriggers = (await api.triggers(state.selectedWorkflowId)).triggers || [];
  renderWorkflowTriggers();
}

export async function fireWorkflowTrigger(source) {
  const id = source?.dataset?.triggerId;
  if (!id) return;
  await api.fireTrigger(id, {});
  state.workflowTriggers = (await api.triggers(state.selectedWorkflowId)).triggers || [];
  state.factoryStatus = await api.factoryStatus();
  renderWorkflowTriggers();
  renderFactoryStatus();
}

export function fillLineEditor(id) {
  selectedLineId = id || '';
  const line = selectedLine();
  const rule = firstRule(line);
  const set = (field, value) => { const el = document.getElementById(field); if (el) el.value = value ?? ''; };
  const source = line ? agentIdForName(line.from) : (state.agents[0]?.id || '');
  const target = line ? agentIdForName(line.to) : (state.agents[1]?.id || state.agents[0]?.id || '');
  const sourceEl = document.getElementById('lineSource');
  const targetEl = document.getElementById('lineTarget');
  const humanEl = document.getElementById('humanAssigneeId');
  if (sourceEl) sourceEl.innerHTML = agentOptions(source);
  if (targetEl) targetEl.innerHTML = agentOptions(target);
  if (humanEl) humanEl.innerHTML = humanOptions(line?.humanAssigneeId || '');

  set('lineName', line?.name || '');
  set('lineType', line?.lineType || 'NORMAL');
  set('lineRuleField', line ? (rule.field || '') : '');
  set('lineRuleOperator', line ? (rule.operator || 'ALWAYS') : 'ALWAYS');
  set('lineRuleValue', line ? conditionValueToEditor(rule.value) : 'ANY_OUTPUT');
  set('linePriority', line?.priority ?? '0');
  set('payloadMode', line?.payloadMode || 'FULL_OUTPUT');
  set('payloadSelector', line?.payloadSelector || '');
  set('payloadTemplate', line?.payloadTemplate || '');
  set('splitGroup', line?.splitGroup || '');
  set('mergeGroup', line?.mergeGroup || '');
  set('mergeStrategy', line?.mergeStrategy || '');
  set('requiredCount', line?.requiredCount ?? '');
  set('artifactOperation', line?.artifactOperation || '');
  set('artifactInputType', line?.artifactInputType || '');
  set('artifactSchema', line?.artifactSchema || '');
  set('artifactOutputFormats', (line?.artifactOutputFormats || []).join(', '));
  set('artifactDedupeKeys', (line?.artifactDedupeKeys || []).join(', '));
  set('artifactFileName', line?.artifactFileName || '');
  set('retryLimit', line?.retryLimit ?? '');
  set('retryPrompt', line?.retryPrompt || '');
  set('fallbackOrder', line?.fallbackOrder ?? '');
  set('humanAssigneeId', line?.humanAssigneeId || '');
  set('humanInstructions', line?.humanInstructions || '');
  set('lineActive', line?.isActive === false ? 'false' : 'true');
  set('lineLoopClosing', line?.isLoopClosing ? 'true' : 'false');
  syncLineRuleControls();
  markWorkflowNoneControls();
  setLineStatus(line ? 'Loaded workflow line.' : 'Draft ready.');
}

export function syncLineRuleControls() {
  const operatorEl = document.getElementById('lineRuleOperator');
  const fieldEl = document.getElementById('lineRuleField');
  const valueEl = document.getElementById('lineRuleValue');
  if (operatorEl && fieldEl && valueEl && operatorEl.value === 'ALWAYS') {
    fieldEl.value = '';
    valueEl.value = 'ANY_OUTPUT';
  }
}

export function setSelectedWorkflow(id) {
  state.selectedWorkflowId = id || '';
  if (state.selectedWorkflowId) localStorage.setItem('boardroomSelectedWorkflowId', state.selectedWorkflowId);
  selectedLineId = '';
}

function readLineEditor() {
  syncLineRuleControls();
  const sourceEl = document.getElementById('lineSource');
  const targetEl = document.getElementById('lineTarget');
  const sourceName = sourceEl?.selectedOptions?.[0]?.textContent?.trim() || 'source';
  const targetName = targetEl?.selectedOptions?.[0]?.textContent?.trim() || 'target';
  const operator = getValue('lineRuleOperator') || 'EQUALS';
  const field = operator === 'ALWAYS' ? 'output' : (getValue('lineRuleField') || 'status');
  const ruleValue = operator === 'ALWAYS' ? 'ANY_OUTPUT' : parseConditionValue(getValue('lineRuleValue'), operator);
  const lineType = getValue('lineType') || 'NORMAL';
  const explicitName = getValue('lineName').trim();
  const generatedName = (sourceName + '-to-' + targetName + '-' + (operator === 'ALWAYS' ? 'handoff' : (ruleValue || lineType || 'route'))).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  return {
    name: explicitName || generatedName,
    workflowId: state.selectedWorkflowId,
    sourceAgentId: sourceEl?.value || '',
    targetAgentId: targetEl?.value || '',
    conditionRule: { field, operator, value: ruleValue },
    lineType,
    payloadMode: getValue('payloadMode') || 'FULL_OUTPUT',
    payloadSelector: blankToNull(getValue('payloadSelector')),
    payloadTemplate: blankToNull(getValue('payloadTemplate')),
    splitGroup: blankToNull(getValue('splitGroup')),
    mergeGroup: blankToNull(getValue('mergeGroup')),
    mergeStrategy: blankToNull(getValue('mergeStrategy')),
    requiredCount: blankToNull(getValue('requiredCount')),
    artifactOperation: blankToNull(getValue('artifactOperation')),
    artifactInputType: blankToNull(getValue('artifactInputType')),
    artifactSchema: blankToNull(getValue('artifactSchema')),
    artifactOutputFormats: getValue('artifactOutputFormats'),
    artifactDedupeKeys: getValue('artifactDedupeKeys'),
    artifactFileName: blankToNull(getValue('artifactFileName')),
    retryLimit: blankToNull(getValue('retryLimit')),
    retryPrompt: blankToNull(getValue('retryPrompt')),
    fallbackOrder: blankToNull(getValue('fallbackOrder')),
    humanAssigneeId: blankToNull(getValue('humanAssigneeId')),
    humanInstructions: blankToNull(getValue('humanInstructions')),
    priority: Number(getValue('linePriority') || 0),
    isActive: getValue('lineActive') !== 'false',
    isLoopClosing: getValue('lineLoopClosing') === 'true'
  };
}

function nodeStatus(message, bad = false) {
  const el = document.getElementById('nodeEditorStatus');
  if (el) { el.textContent = message; el.className = 'editor-status' + (bad ? ' bad' : ''); }
}

function connectionStatus(message, bad = false) {
  const el = document.getElementById('connectionEditorStatus');
  if (el) { el.textContent = message; el.className = 'editor-status' + (bad ? ' bad' : ''); }
}

function setValue(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = value ?? '';
}

function parseEditorJson(id) {
  const raw = getValue(id).trim();
  return raw ? JSON.parse(raw) : {};
}

function nodeConfigWithoutInputBuilder(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return {};
  const copy = { ...config };
  delete copy.inputBuilder;
  return copy;
}

function fieldNamesForRecipe(recipe) {
  if (recipe === 'PLAY_BY_PLAY_TIMELINE') return ['MatchEvents', 'Timeline'];
  if (recipe === 'REPORT_TIMELINE') return ['MatchAnalysis', 'ReportTimeline', 'TimelineReport', 'timelinereport'];
  if (recipe === 'BOTH_TIMELINES') return ['MatchEvents', 'MatchAnalysis', 'Timeline', 'ReportTimeline', 'TimelineReport', 'timelinereport'];
  if (recipe === 'SOURCES') return ['SourcesAccessed', 'SourcesUnaccessed'];
  if (recipe === 'FORMATIONS') return ['HomeTeam', 'AwayTeam'];
  if (recipe === 'CUSTOM') return parseCsv(getValue('nodeMemoryCustomFields'));
  return [];
}

function parseCsv(value) {
  return String(value || '').split(',').map(item => item.trim()).filter(Boolean);
}

function dedupeConfig(kind) {
  if (kind === 'timeline') return { enabled: true, keys: ['minute', 'eventType', 'player', 'evidenceSummary'], mode: 'exact' };
  if (kind === 'report_timeline') return { enabled: true, keys: ['minute', 'theme', 'team', 'evidenceSummary'], mode: 'exact' };
  if (kind === 'hash_object') return { enabled: true, mode: 'hash_object' };
  return undefined;
}

function sourceConfigFromEditor() {
  const scope = getValue('nodeMemorySource');
  if (!scope) return undefined;
  const source = { scope };
  const beforeCurrentTask = getValue('nodeMemoryBeforeTask');
  if (beforeCurrentTask !== '') source.beforeCurrentTask = beforeCurrentTask === 'true';
  const nodeId = getValue('nodeMemorySourceNode');
  if (scope === 'specific_nodes' && nodeId) source.nodeIds = [nodeId];
  return source;
}

function buildInputBuilderFromRecipe() {
  const recipe = getValue('nodeMemoryRecipe');
  if (!recipe) return parseEditorJson('nodeInputBuilder');
  const merge = getValue('nodeMemoryMerge');
  const names = fieldNamesForRecipe(recipe);
  if (!names.length) return {};
  const includeSource = getValue('nodeMemoryIncludeSource');
  const inputMode = getValue('nodeMemoryInputMode');
  const source = sourceConfigFromEditor();
  const dedupeKind = getValue('nodeMemoryDedupe');
  if (recipe === 'BOTH_TIMELINES' && dedupeKind === 'both_timelines') {
    const reportCollector = {
      names: ['MatchAnalysis', 'ReportTimeline', 'TimelineReport', 'timelinereport'],
      source,
      merge: merge || undefined,
      outputKey: 'MatchAnalysis',
      includeSource: includeSource === '' ? undefined : includeSource === 'true',
      dedupe: dedupeConfig('report_timeline')
    };
    const timelineCollector = {
      names: ['MatchEvents', 'Timeline'],
      source,
      merge: merge || undefined,
      outputKey: 'MatchEvents',
      includeSource: includeSource === '' ? undefined : includeSource === 'true',
      dedupe: dedupeConfig('timeline')
    };
    [reportCollector, timelineCollector].forEach(collector => Object.keys(collector).forEach(key => collector[key] === undefined && delete collector[key]));
    const builder = { collectFields: [reportCollector, timelineCollector] };
    if (inputMode === 'memory_only') builder.mergeMode = 'replace_payload';
    return builder;
  }
  const collector = {
    names,
    source,
    merge: merge || undefined,
    outputKey: getValue('nodeMemoryOutputKey').trim() || undefined,
    includeSource: includeSource === '' ? undefined : includeSource === 'true',
    dedupe: dedupeConfig(dedupeKind)
  };
  Object.keys(collector).forEach(key => collector[key] === undefined && delete collector[key]);
  const builder = { collectFields: collector };
  if (inputMode === 'memory_only') builder.mergeMode = 'replace_payload';
  return builder;
}

function recipeForInputBuilder(builder) {
  const collectors = Array.isArray(builder?.collectFields) ? builder.collectFields : (builder?.collectFields ? [builder.collectFields] : []);
  const names = collectors.flatMap(collector => collector?.names || collector?.fields || []).map(name => String(name).toLowerCase());
  const hasTimeline = names.some(name => ['matchevents', 'timeline'].includes(name));
  const hasReport = names.some(name => ['matchanalysis', 'reporttimeline', 'timelinereport'].includes(name));
  if (hasTimeline && hasReport) return 'BOTH_TIMELINES';
  if (hasTimeline) return 'PLAY_BY_PLAY_TIMELINE';
  if (hasReport) return 'REPORT_TIMELINE';
  if (names.includes('sourcesaccessed') || names.includes('sourcesunaccessed')) return 'SOURCES';
  if (names.includes('hometeam') || names.includes('awayteam')) return 'FORMATIONS';
  return names.length ? 'CUSTOM' : '';
}

function fillMemoryRecipeControls(builder) {
  const collectors = Array.isArray(builder?.collectFields) ? builder.collectFields : (builder?.collectFields ? [builder.collectFields] : []);
  const collector = collectors[0];
  const recipe = recipeForInputBuilder(builder);
  setValue('nodeMemoryRecipe', recipe);
  setValue('nodeMemorySource', collector?.source?.scope || '');
  setValue('nodeMemorySourceNode', collector?.source?.nodeIds?.[0] || '');
  setValue('nodeMemoryBeforeTask', collector?.source?.beforeCurrentTask === true ? 'true' : collector?.source?.beforeCurrentTask === false ? 'false' : '');
  setValue('nodeMemoryInputMode', builder?.mergeMode === 'replace_payload' ? 'memory_only' : '');
  setValue('nodeMemoryMerge', collector?.merge || '');
  const dedupeModes = collectors.map(item => {
    const dedupe = item?.dedupe;
    if (dedupe?.mode === 'hash_object') return 'hash_object';
    if ((dedupe?.keys || []).includes('theme')) return 'report_timeline';
    return dedupe?.enabled ? 'timeline' : '';
  }).filter(Boolean);
  const dedupeMode = dedupeModes.includes('timeline') && dedupeModes.includes('report_timeline') ? 'both_timelines' : (dedupeModes[0] || '');
  setValue('nodeMemoryDedupe', dedupeMode);
  setValue('nodeMemoryOutputKey', collector?.outputKey || '');
  setValue('nodeMemoryCustomFields', recipe === 'CUSTOM' ? (collector?.names || collector?.fields || []).join(', ') : '');
  setValue('nodeMemoryIncludeSource', collector?.includeSource === true ? 'true' : collector?.includeSource === false ? 'false' : '');
  setValue('nodeInputBuilder', recipe ? '' : (builder ? JSON.stringify(builder, null, 2) : ''));
}

async function refreshNodeWorkflowEditor() {
  const graph = await api.workflow(state.selectedWorkflowId);
  setWorkflowGraph(graph);
  renderWorkflowCanvases();
  renderWorkflowTable();
}

export function selectWorkflowNode(source) {
  selectedNodeId = source?.dataset?.nodeId || '';
  fillNodeEditor(selectedNodeId);
  document.querySelectorAll('#workflowLineTable tr.selected-row').forEach(row => {
    row.classList.remove('selected-row');
    row.style.background = '';
    row.style.outline = '';
    row.style.cursor = 'pointer';
  });
  const row = source?.closest?.('tr');
  if (row) {
    row.classList.add('selected-row');
    row.style.background = 'rgba(255,230,109,0.16)';
    row.style.outline = '1px solid #ffe66d';
    row.style.cursor = 'pointer';
  }
}

export function newWorkflowNodeDraft() {
  selectedNodeId = '';
  fillNodeEditor('');
  document.querySelectorAll('#workflowLineTable tr.selected-row').forEach(row => {
    row.classList.remove('selected-row');
    row.style.background = '';
    row.style.outline = '';
    row.style.cursor = 'pointer';
  });
}

function applyAgentNodeDefaults(force = false) {
  if (getValue('nodeType') !== 'AGENT') return;
  const agentId = getValue('nodeAgent');
  if (!agentId) return;
  const nameInput = document.getElementById('nodeName');
  const keyInput = document.getElementById('nodeKey');
  const currentName = getValue('nodeName').trim();
  const previousDefault = nameInput?.dataset.defaultAgentNodeName || '';
  if (!force && selectedNodeId && currentName) return;
  if (!force && currentName && currentName !== previousDefault) return;
  const name = defaultAgentNodeName(agentId, selectedNodeId);
  if (!name) return;
  setValue('nodeName', name);
  if (nameInput) nameInput.dataset.defaultAgentNodeName = name;
  if (keyInput && (!getValue('nodeKey').trim() || getValue('nodeKey').trim() === nodeKeyFromName(previousDefault))) {
    setValue('nodeKey', nodeKeyFromName(name));
  }
  markWorkflowNoneControls();
}

export function openWorkflowAgentNodePicker() {
  if (!state.selectedWorkflowId) return nodeStatus('Select a workflow first.', true);
  if (!state.agents.length) return nodeStatus('No agents loaded yet.', true);
  const backdrop = document.getElementById('agentPickerBackdrop');
  const title = document.getElementById('agentPickerTitle');
  const grid = document.getElementById('agentPickerGrid');
  if (!backdrop || !grid) return nodeStatus('Agent picker is not available.', true);
  backdrop.dataset.pickerPurpose = 'workflow-node';
  if (title) title.textContent = 'Add Agent Node';
  grid.innerHTML = state.agents.map(agent =>
    '<button class="agent-choice" data-agent-id="' + esc(agent.id) + '" data-agent-name="' + esc(agent.name) + '">'
    + '<span class="avatar bevel-in" style="background:' + colorFor(agent.name) + '">' + esc(initials(agent.name)) + '</span>'
    + '<span><b>' + esc(prettyName(agent.name)) + '</b><br><small>' + esc(agent.provider || '') + ' / ' + esc(agent.status || '') + '</small></span>'
    + '</button>'
  ).join('');
  nodeStatus('Choose an agent to add as a workflow node.');
  backdrop.classList.add('on');
}

export async function chooseWorkflowAgentNode(source) {
  const agentId = source?.dataset?.agentId || '';
  const agent = agentById(agentId);
  const backdrop = document.getElementById('agentPickerBackdrop');
  if (backdrop) {
    backdrop.classList.remove('on');
    delete backdrop.dataset.pickerPurpose;
  }
  if (!agent) return nodeStatus('Agent choice was not found.', true);
  const name = defaultAgentNodeName(agent.id);
  const body = {
    workflowId: state.selectedWorkflowId,
    key: nodeKeyFromName(name),
    name,
    nodeType: 'AGENT',
    agentId: agent.id,
    humanAssigneeId: null,
    connectorId: null,
    isEntry: !(state.workflowGraph?.nodes || []).length,
    config: {}
  };
  try {
    nodeStatus('Adding ' + agent.name + '...');
    const result = await api.createWorkflowNode(body);
    selectedNodeId = result.node?.id || '';
    await refreshNodeWorkflowEditor();
    nodeStatus('Added agent node: ' + name + '.');
  } catch (error) {
    nodeStatus('Add agent failed: ' + error.message, true);
  }
}

export function newWorkflowConnectionDraft() {
  selectedConnectionId = '';
  fillConnectionEditor('');
  document.querySelectorAll('#workflowLineTable tr.selected-connection-row').forEach(row => {
    row.classList.remove('selected-connection-row');
    row.style.background = '';
    row.style.outline = '';
    row.style.cursor = 'pointer';
  });
}

export function fillNodeEditor(id) {
  selectedNodeId = id || '';
  const node = selectedNode();
  const nameInput = document.getElementById('nodeName');
  if (nameInput) nameInput.dataset.defaultAgentNodeName = '';
  setValue('nodeName', node?.name || '');
  setValue('nodeKey', node?.key || '');
  setValue('nodeType', node?.nodeType || 'AGENT');
  setValue('nodeAgent', node?.agentId || node?.agent?.id || '');
  setValue('nodeHuman', node?.humanAssigneeId || node?.humanAssignee?.id || '');
  const connectorSelect = document.getElementById('nodeConnectorId');
  if (connectorSelect) connectorSelect.innerHTML = toolOptions(node?.connectorId || '');
  setValue('nodeConnectorId', node?.connectorId || '');
  setValue('nodeIsEntry', node?.isEntry ? 'true' : 'false');
  fillMemoryRecipeControls(node?.config?.inputBuilder || null);
  const visibleConfig = nodeConfigWithoutInputBuilder(node?.config);
  setValue('nodeConfig', Object.keys(visibleConfig).length ? JSON.stringify(visibleConfig, null, 2) : '');
  markWorkflowNoneControls();
  nodeStatus(node ? 'Loaded workflow node.' : 'Draft ready.');
}

export function selectWorkflowConnection(source) {
  if (source?.dataset?.action === 'deleteWorkflowConnection') return;
  selectedConnectionId = source?.dataset?.connectionId || '';
  fillConnectionEditor(selectedConnectionId);
  document.querySelectorAll('#workflowLineTable tr.selected-connection-row').forEach(row => {
    row.classList.remove('selected-connection-row');
    row.style.background = '';
    row.style.outline = '';
    row.style.cursor = 'pointer';
  });
  const row = source?.closest?.('tr');
  if (row) {
    row.classList.add('selected-connection-row');
    row.style.background = 'rgba(255,230,109,0.16)';
    row.style.outline = '1px solid #ffe66d';
    row.style.cursor = 'pointer';
  }
}

function fillConnectionEditor(id) {
  selectedConnectionId = id || '';
  const connection = selectedConnection();
  const rule = firstRule(connection);
  setValue('connectionName', connection?.name || '');
  setValue('connectionSource', connection?.sourceNodeId || '');
  setValue('connectionTarget', connection?.targetNodeId || '');
  setValue('connectionRuleField', rule?.operator === 'ALWAYS' ? '' : (rule?.field || ''));
  setValue('connectionRuleOperator', rule?.operator || 'ALWAYS');
  setValue('connectionRuleValue', rule?.operator === 'ALWAYS' ? '' : conditionValueToEditor(rule?.value));
  setValue('connectionPayloadMode', connection?.payloadMode || 'FULL_OUTPUT');
  setValue('connectionPayloadSelector', connection?.payloadSelector || '');
  setValue('connectionPayloadTemplate', connection?.payloadTemplate || '');
  setValue('connectionPriority', connection?.priority ?? 1);
  setValue('connectionActive', connection?.isActive === false ? 'false' : 'true');
  setValue('connectionLoopClosing', connection?.isLoopClosing ? 'true' : 'false');
  setValue('connectionConfig', connection?.config && Object.keys(connection.config).length ? JSON.stringify(connection.config, null, 2) : '');
  connectionStatus(connection ? 'Loaded connector.' : 'Connector draft ready.');
}

function focusConnectionEditor() {
}

function beginGraphConnectorDraft(detail) {
  if (!document.getElementById('connectionSource')) return;
  selectedConnectionId = '';
  fillConnectionEditor('');
  setValue('connectionSource', detail?.sourceNodeId || '');
  setValue('connectionTarget', '');
  setValue('connectionRuleField', '');
  setValue('connectionRuleOperator', 'ALWAYS');
  setValue('connectionRuleValue', '');
  setValue('connectionPayloadMode', 'FULL_OUTPUT');
  setValue('connectionPayloadSelector', '');
  setValue('connectionPayloadTemplate', '');
  setValue('connectionActive', 'true');
  setValue('connectionLoopClosing', 'false');
  setValue('connectionConfig', '');
  if (!getValue('connectionPriority')) setValue('connectionPriority', '1');
  connectionStatus('Connector source selected: ' + (detail?.sourceNodeName || 'source') + '. Click the next node.');
  markWorkflowNoneControls();
}

async function completeGraphConnectorDraft(detail) {
  if (!document.getElementById('connectionSource')) return;
  selectedConnectionId = '';
  const sourceNodeId = detail?.sourceNodeId || getValue('connectionSource');
  const targetNodeId = detail?.targetNodeId || '';
  setValue('connectionSource', sourceNodeId);
  setValue('connectionTarget', targetNodeId);
  if (!getValue('connectionPayloadMode')) setValue('connectionPayloadMode', 'FULL_OUTPUT');
  if (!getValue('connectionRuleOperator')) setValue('connectionRuleOperator', 'ALWAYS');
  if (!getValue('connectionPriority')) setValue('connectionPriority', String(nextConnectionPriority()));
  markWorkflowNoneControls();
  const sourceName = detail?.sourceNodeName || 'source';
  const targetName = detail?.targetNodeName || 'target';
  const existing = findConnectionByNodes(sourceNodeId, targetNodeId);
  if (existing) {
    selectedConnectionId = existing.id;
    fillConnectionEditor(existing.id);
    connectionStatus('Existing connector selected: ' + sourceName + ' -> ' + targetName + '.');
    return;
  }
  if (!state.selectedWorkflowId || !sourceNodeId || !targetNodeId) {
    connectionStatus('Connector target could not be saved. Choose source and target nodes.', true);
    return;
  }
  try {
    connectionStatus('Creating connector: ' + sourceName + ' -> ' + targetName + '...');
    const result = await api.createWorkflowConnection(readConnectionEditor());
    selectedConnectionId = result.connection?.id || '';
    await refreshNodeWorkflowEditor();
    connectionStatus('Connector created: ' + sourceName + ' -> ' + targetName + '.');
  } catch (error) {
    connectionStatus('Create failed: ' + error.message, true);
  }
}

function readConnectionEditor() {
  const sourceNodeId = getValue('connectionSource');
  const targetNodeId = getValue('connectionTarget');
  const sourceName = document.getElementById('connectionSource')?.selectedOptions?.[0]?.textContent?.trim() || 'source';
  const targetName = document.getElementById('connectionTarget')?.selectedOptions?.[0]?.textContent?.trim() || 'target';
  const explicitName = getValue('connectionName').trim();
  const generatedName = (sourceName + '-to-' + targetName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const operator = getValue('connectionRuleOperator') || 'ALWAYS';
  const field = operator === 'ALWAYS' ? 'output' : (getValue('connectionRuleField').trim() || 'status');
  return {
    workflowId: state.selectedWorkflowId,
    name: explicitName || generatedName || 'connector',
    sourceNodeId,
    targetNodeId,
    conditionRule: { field, operator, value: parseConditionValue(getValue('connectionRuleValue'), operator) },
    payloadMode: getValue('connectionPayloadMode') || 'FULL_OUTPUT',
    payloadSelector: blankToNull(getValue('connectionPayloadSelector')),
    payloadTemplate: blankToNull(getValue('connectionPayloadTemplate')),
    priority: Number(getValue('connectionPriority') || 1),
    isActive: getValue('connectionActive') !== 'false',
    isLoopClosing: getValue('connectionLoopClosing') === 'true',
    config: parseEditorJson('connectionConfig')
  };
}

function readNodeEditor() {
  const nodeType = getValue('nodeType') || 'AGENT';
  const agentId = getValue('nodeAgent');
  const name = getValue('nodeName').trim() || (nodeType === 'AGENT' ? defaultAgentNodeName(agentId, selectedNodeId) : '');
  const key = nodeKeyFromName(getValue('nodeKey').trim() || name);
  const config = parseEditorJson('nodeConfig');
  const inputBuilder = buildInputBuilderFromRecipe();
  if (Object.keys(inputBuilder).length) config.inputBuilder = inputBuilder;
  return {
    workflowId: state.selectedWorkflowId,
    key,
    name,
    nodeType,
    agentId: nodeType === 'AGENT' ? blankToNull(agentId) : null,
    humanAssigneeId: nodeType === 'HUMAN' ? blankToNull(getValue('nodeHuman')) : null,
    connectorId: ['INTEGRATION', 'TOOL'].includes(nodeType) ? blankToNull(getValue('nodeConnectorId')) : null,
    isEntry: getValue('nodeIsEntry') === 'true',
    config
  };
}

export async function createWorkflowNode() {
  const body = readNodeEditor();
  if (!state.selectedWorkflowId) return nodeStatus('Select a workflow first.', true);
  if (!body.name || !body.key) return nodeStatus('Node name is required.', true);
  try {
    nodeStatus('Creating node...');
    const result = await api.createWorkflowNode(body);
    selectedNodeId = result.node?.id || '';
    await refreshNodeWorkflowEditor();
  } catch (error) {
    nodeStatus('Create failed: ' + error.message, true);
  }
}

export async function saveWorkflowNode() {
  const node = selectedNode();
  if (!node?.id) return nodeStatus('Click a workflow node first.', true);
  const body = readNodeEditor();
  if (!body.name || !body.key) return nodeStatus('Node name is required.', true);
  try {
    nodeStatus('Saving node...');
    await api.updateWorkflowNode(node.id, body);
    await refreshNodeWorkflowEditor();
    nodeStatus('Workflow node saved.');
  } catch (error) {
    nodeStatus('Save failed: ' + error.message, true);
  }
}

export async function createWorkflowConnection() {
  if (!state.selectedWorkflowId) return connectionStatus('Select a workflow first.', true);
  const body = readConnectionEditor();
  if (!body.sourceNodeId || !body.targetNodeId) return connectionStatus('Choose source and target nodes.', true);
  try {
    connectionStatus('Creating connector...');
    const result = await api.createWorkflowConnection(body);
    selectedConnectionId = result.connection?.id || '';
    await refreshNodeWorkflowEditor();
  } catch (error) {
    connectionStatus('Create failed: ' + error.message, true);
  }
}

export async function saveWorkflowConnection() {
  const connection = selectedConnection();
  if (!connection?.id) return connectionStatus('Click a connector first.', true);
  const body = readConnectionEditor();
  if (!body.sourceNodeId || !body.targetNodeId) return connectionStatus('Choose source and target nodes.', true);
  try {
    connectionStatus('Saving connector...');
    await api.updateWorkflowConnection(connection.id, body);
    await refreshNodeWorkflowEditor();
    connectionStatus('Connector saved.');
  } catch (error) {
    connectionStatus('Save failed: ' + error.message, true);
  }
}

export async function deleteWorkflowNode(source) {
  const id = source?.dataset?.nodeId || selectedNodeId;
  if (!id || !confirm('Delete workflow node?')) return;
  await api.deleteWorkflowNode(id);
  if (String(selectedNodeId) === String(id)) selectedNodeId = '';
  await refreshNodeWorkflowEditor();
}

export async function deleteSelectedWorkflowNode() {
  if (!selectedNodeId) return nodeStatus('Click a workflow node first.', true);
  await deleteWorkflowNode({ dataset: { nodeId: selectedNodeId } });
}

export async function deleteWorkflowConnection(source) {
  const id = source?.dataset?.connectionId;
  if (!id || !confirm('Delete connector?')) return;
  await api.deleteWorkflowConnection(id);
  if (String(selectedConnectionId) === String(id)) selectedConnectionId = '';
  await refreshNodeWorkflowEditor();
}

export function newLineDraft() {
  selectedLineId = '';
  const select = document.getElementById('lineEditorSelect');
  if (select) select.value = '';
  fillLineEditor('');
}

export async function createWorkflowConfig() {
  const name = getValue('newWorkflowName').trim();
  const mode = getValue('newWorkflowMode') || 'JOB';
  if (!name) { setWorkflowStatus('Workflow name is required.', true); return false; }
  try {
    setWorkflowStatus('Creating workflow...');
    const result = await api.createWorkflow({ name, mode, description: '' });
    state.workflows = await api.workflows();
    state.selectedWorkflowId = result.workflow?.id || state.workflows.find(workflow => workflow.name === name)?.id || state.selectedWorkflowId;
    setWorkflowGraph(await api.workflow(state.selectedWorkflowId));
    selectedLineId = '';
    renderWorkflowCanvases();
    renderWorkflowTable();
    return true;
  } catch (error) {
    setWorkflowStatus('Create failed: ' + error.message, true);
    return false;
  }
}

export async function chooseWorkflowWorkingDirectory() {
  const target = document.getElementById('workflowWorkingDirectory');
  if (!target) return;
  if (window.cashgrabDesktop?.selectFolder) {
    const folder = await window.cashgrabDesktop.selectFolder();
    if (folder) {
      target.value = folder;
      setWorkflowStatus('Folder selected. Click Save Folder to apply it.');
    }
    return;
  }
  const folder = prompt('Paste workflow working directory path:', target.value || '');
  if (folder !== null) {
    target.value = folder.trim();
    setWorkflowStatus('Folder path entered. Click Save Folder to apply it.');
  }
}

export async function saveWorkflowWorkingDirectory() {
  const workflow = currentWorkflow();
  if (!workflow?.id) { setWorkflowStatus('Select a workflow first.', true); return false; }
  const workingDirectory = getValue('workflowWorkingDirectory').trim();
  try {
    setWorkflowStatus('Saving workflow folder...');
    const result = await api.updateWorkflow(workflow.id, { workingDirectory });
    const updated = result.workflow;
    state.workflows = state.workflows.map(item => String(item.id) === String(workflow.id) ? { ...item, ...updated } : item);
    renderWorkflowTable();
    setWorkflowStatus(workingDirectory ? 'Workflow folder saved.' : 'Workflow folder cleared.');
    return true;
  } catch (error) {
    setWorkflowStatus('Folder save failed: ' + error.message, true);
    return false;
  }
}

export async function deleteWorkflowConfig() {
  const workflow = currentWorkflow();
  if (!workflow?.id) { setWorkflowStatus('Select a workflow to delete.', true); return false; }
  if (!confirm('Delete workflow ' + workflow.name + '? This also deletes its workflow nodes, connectors, and legacy lines.')) return false;
  try {
    setWorkflowStatus('Deleting workflow...');
    await api.deleteWorkflow(workflow.id);
    state.workflows = await api.workflows();
    state.selectedWorkflowId = state.workflows[0]?.id || '';
    if (state.selectedWorkflowId) setWorkflowGraph(await api.workflow(state.selectedWorkflowId));
    else setWorkflowGraph({ model: 'legacy-lines', nodes: [], connections: [], lines: [] });
    selectedLineId = '';
    renderWorkflowCanvases();
    renderWorkflowTable();
    setWorkflowStatus('Workflow deleted.');
    return true;
  } catch (error) {
    setWorkflowStatus('Delete failed: ' + error.message, true);
    return false;
  }
}

export async function saveLineConfig() {
  const line = selectedLine();
  if (!line?.id || !selectedLineId) { setLineStatus('Select an existing line first.', true); return false; }
  try {
    setLineStatus('Saving workflow line...');
    await api.updateLine(line.id, readLineEditor());
    setLineStatus('Workflow line saved.');
    return true;
  } catch (error) {
    setLineStatus('Save failed: ' + error.message, true);
    return false;
  }
}

export async function createLineConfig() {
  const body = readLineEditor();
  const missing = [];
  if (!body.workflowId) missing.push('workflow');
  if (!body.sourceAgentId) missing.push('source agent');
  if (!body.targetAgentId) missing.push('target agent');
  if (body.conditionRule.operator !== 'ALWAYS' && !body.conditionRule.value) missing.push('rule value');
  if (missing.length) {
    setLineStatus('Missing: ' + missing.join(', ') + '.', true);
    return false;
  }
  try {
    setLineStatus('Creating workflow line...');
    await api.createLine(body);
    setLineStatus('Workflow line created.');
    return true;
  } catch (error) {
    setLineStatus('Create failed: ' + error.message, true);
    return false;
  }
}

export async function deleteLineConfig() {
  const line = selectedLine();
  if (!line?.id || !selectedLineId) { setLineStatus('Select a saved line to delete.', true); return false; }
  if (!confirm('Delete workflow line ' + (line.name || line.id) + '?')) return false;
  try {
    setLineStatus('Deleting workflow line...');
    await api.deleteLine(line.id);
    selectedLineId = '';
    setLineStatus('Workflow line deleted.');
    return true;
  } catch (error) {
    setLineStatus('Delete failed: ' + error.message, true);
    return false;
  }
}

export async function validateWorkflow() {
  try {
    if (state.workflowGraph?.model === 'nodes') connectionStatus('Validating workflow...');
    else setLineStatus('Validating workflow...');
    const report = await api.validateWorkflow(state.selectedWorkflowId);
    const issues = [...(report.errors || []), ...(report.warnings || [])];
    const message = issues.length ? issues.join(' | ') : 'Workflow validation passed.';
    const bad = !!(report.errors || []).length;
    if (state.workflowGraph?.model === 'nodes') connectionStatus(message, bad);
    else setLineStatus(message, bad);
  } catch (error) {
    if (state.workflowGraph?.model === 'nodes') connectionStatus('Validation failed: ' + error.message, true);
    else setLineStatus('Validation failed: ' + error.message, true);
  }
}

export function showWorkflowError(error) {
  setHTML('workflowCanvas', '<div class="workflow-error">Workflow unavailable: ' + esc(error.message) + '</div>');
  setHTML('workflowCanvasLarge', '<div class="workflow-error">Workflow unavailable: ' + esc(error.message) + '</div>');
}

async function refreshWorkflowEditorLocal(renderEditor = false) {
  state.workflows = await api.workflows();
  if (!state.selectedWorkflowId && state.workflows[0]) state.selectedWorkflowId = state.workflows[0].id;
  setWorkflowGraph(await api.workflow(state.selectedWorkflowId));
  renderWorkflowCanvases();
  if (renderEditor) renderWorkflowTable();
}

function bindWorkflowEditorFallback() {
  if (window.__boardroomWorkflowEditorFallbackBound) return;
  window.__boardroomWorkflowEditorFallbackBound = true;
  window.addEventListener('workflowGraphConnectStart', event => beginGraphConnectorDraft(event.detail || {}));
  window.addEventListener('workflowGraphConnectComplete', event => {
    completeGraphConnectorDraft(event.detail || {}).catch(error => connectionStatus('Create failed: ' + error.message, true));
  });
  window.addEventListener('workflowGraphAddAgent', () => openWorkflowAgentNodePicker());
  document.addEventListener('change', event => {
    if (event.target.closest?.('#workflowLineTable') && ['nodeAgent', 'nodeType'].includes(event.target.id)) {
      applyAgentNodeDefaults();
    }
    if (event.target.closest?.('#workflowLineTable') && ['lineType', 'lineRuleOperator', 'payloadMode'].includes(event.target.id)) syncLineRuleControls();
  }, true);
  document.addEventListener('click', async event => {
    const workflowAgentChoice = event.target.closest?.('#agentPickerBackdrop[data-picker-purpose="workflow-node"] .agent-choice');
    if (workflowAgentChoice) {
      event.preventDefault();
      event.stopImmediatePropagation();
      await chooseWorkflowAgentNode(workflowAgentChoice);
      return;
    }
    const element = event.target.closest?.('#workflowLineTable [data-action]');
    if (!element) return;
    const action = element.dataset.action;
    if (!['createWorkflowConfig', 'deleteWorkflowConfig', 'newLineDraft', 'saveLineConfig', 'createLineConfig', 'deleteLineConfig', 'validateWorkflow', 'selectWorkflowNode', 'newWorkflowNodeDraft', 'createWorkflowNode', 'saveWorkflowNode', 'deleteSelectedWorkflowNode', 'selectWorkflowConnection', 'newWorkflowConnectionDraft', 'createWorkflowConnection', 'saveWorkflowConnection', 'deleteWorkflowNode', 'deleteWorkflowConnection'].includes(action)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (action === 'createWorkflowConfig') return createWorkflowConfig();
    if (action === 'deleteWorkflowConfig') return deleteWorkflowConfig();
    if (action === 'newLineDraft') return newLineDraft();
    if (action === 'validateWorkflow') return validateWorkflow();
    if (action === 'selectWorkflowNode') return selectWorkflowNode(element);
    if (action === 'newWorkflowNodeDraft') return newWorkflowNodeDraft();
    if (action === 'selectWorkflowConnection') return selectWorkflowConnection(element);
    if (action === 'newWorkflowConnectionDraft') return newWorkflowConnectionDraft();
    if (action === 'createWorkflowNode') return createWorkflowNode();
    if (action === 'saveWorkflowNode') return saveWorkflowNode();
    if (action === 'createWorkflowConnection') return createWorkflowConnection();
    if (action === 'saveWorkflowConnection') return saveWorkflowConnection();
    if (action === 'deleteSelectedWorkflowNode') return deleteSelectedWorkflowNode();
    if (action === 'deleteWorkflowNode') return deleteWorkflowNode(element);
    if (action === 'deleteWorkflowConnection') return deleteWorkflowConnection(element);
    if (action === 'saveLineConfig') {
      if (await saveLineConfig()) await refreshWorkflowEditorLocal(false);
      return;
    }
    if (action === 'createLineConfig') {
      if (await createLineConfig()) await refreshWorkflowEditorLocal(true);
      return;
    }
    if (action === 'deleteLineConfig') {
      if (await deleteLineConfig()) await refreshWorkflowEditorLocal(true);
    }
  }, true);
}

bindWorkflowEditorFallback();
