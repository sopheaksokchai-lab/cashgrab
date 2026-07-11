import { state } from "../core/state.js";
import { esc, prettyName } from "../core/dom.js";
import { renderPromptBox } from "./prompt-console.js";

const TYPE_CLASSES = {
  NORMAL: "normal",
  SPLIT: "split",
  MERGE: "merge",
  HUMAN_WAIT: "human",
  RETRY: "retry",
  FALLBACK: "fallback",
  AGENT: "agent",
  HUMAN: "humanNode",
  INTEGRATION: "integration",
  TOOL: "integration",
  CONDITION: "split",
  CONNECTOR: "connector"
};

let mermaidReady = false;
const renderSerials = new Map();
let connectDraft = null;

function ensureMermaid() {
  const mermaid = window.mermaid;
  if (!mermaid) return null;
  if (!mermaidReady) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "loose",
      theme: "base",
      flowchart: {
        curve: "basis",
        htmlLabels: true,
        nodeSpacing: 58,
        rankSpacing: 76,
        padding: 18
      },
      themeVariables: {
        background: "#080808",
        mainBkg: "#303030",
        primaryColor: "#303030",
        primaryTextColor: "#f5f5f5",
        primaryBorderColor: "#5dade2",
        lineColor: "#5dade2",
        secondaryColor: "#101820",
        tertiaryColor: "#1f1f1f",
        fontFamily: 'Arial, "Helvetica Neue", sans-serif',
        fontSize: "13px"
      }
    });
    mermaidReady = true;
  }
  return mermaid;
}

function cleanMermaidText(value, fallback = "") {
  const text = String(value ?? fallback ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/"/g, "'")
    .replace(/[|{}[\]<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text || fallback || "Workflow";
}

function cleanMermaidLabelLines(lines, fallback = "") {
  const parts = lines.map(line => cleanMermaidText(line, "")).filter(Boolean);
  return parts.length ? parts.join("<br/>") : cleanMermaidText(fallback, "Workflow");
}

function nodeLabel(name) {
  const agent = state.agents.find(item => item.name === name);
  const meta = [agent?.provider, agent?.status].filter(Boolean).join(" / ");
  return meta
    ? cleanMermaidLabelLines([prettyName(name), meta], prettyName(name))
    : cleanMermaidText(prettyName(name), prettyName(name));
}

function workflowNodeLabel(node) {
  const name = node.agentName || node.humanName || node.name;
  const meta = node.nodeType === "AGENT"
    ? [node.provider, node.model].filter(Boolean).join(" / ")
    : node.nodeType === "HUMAN"
      ? [node.humanRole || "Human", node.humanName].filter(Boolean).join(" / ")
      : node.nodeType === "INTEGRATION"
        ? [node.connectorId || "Integration", node.config?.action].filter(Boolean).join(" / ")
        : node.nodeType;
  const prefix = node.nodeType === "HUMAN"
    ? "★ "
    : ["SPLIT", "MERGE", "INTEGRATION", "TOOL", "CONDITION"].includes(node.nodeType)
      ? "△ "
      : "";
  return cleanMermaidLabelLines([prefix + prettyName(name), meta], prettyName(name));
}

export function ruleLabel(rule, fallback) {
  const rules = Array.isArray(rule) ? rule : [rule];
  const labels = rules
    .filter(Boolean)
    .map(r => r?.operator === "ALWAYS" ? "ANY OUTPUT" : (r.value !== undefined && r.value !== null ? String(r.value) : ""))
    .filter(Boolean);
  return labels.length ? labels.join(" + ") : fallback;
}

function behaviorLabel(line) {
  const type = line.lineType || "NORMAL";
  const base = ruleLabel(line.rule, line.name);
  const artifact = line.artifactOperation ? " + BOARDROOM " + String(line.artifactOperation).replace(/_/g, " ") : "";
  if (type === "SPLIT") return "SPLIT " + (line.splitGroup || base) + artifact;
  if (type === "MERGE") return "MERGE " + (line.mergeGroup || base) + artifact;
  if (type === "HUMAN_WAIT") return "HUMAN APPROVAL";
  if (type === "RETRY") return "RETRY " + base;
  if (type === "FALLBACK") return "FALLBACK " + base;
  return base + artifact;
}

function stableNodeIds(lines) {
  const names = [];
  const seen = new Set();
  for (const line of lines) {
    for (const name of [line.from, line.to]) {
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
  }
  return new Map(names.map((name, index) => [name, `n${index}`]));
}

function stableWorkflowNodeIds(nodes) {
  return new Map(nodes.map((node, index) => [node.id, `wn${index}`]));
}

function renderedNodeElement(svg, renderId) {
  const matcher = new RegExp("(^|[-_])" + renderId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[-_])");
  return Array.from(svg.querySelectorAll("g.node")).find(element => matcher.test(element.id || ""));
}

function dispatchWorkflowGraphEvent(name, detail) {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

function mermaidSource(lines) {
  const nodeIds = stableNodeIds(lines);
  const source = [
    "flowchart LR",
    "  classDef normal fill:#303030,stroke:#5dade2,color:#f5f5f5,stroke-width:1px;",
    "  classDef split fill:#303030,stroke:#8ec5ff,color:#f5f5f5,stroke-width:1px;",
    "  classDef merge fill:#303030,stroke:#49d17d,color:#f5f5f5,stroke-width:1px;",
    "  classDef human fill:#303030,stroke:#d7b7ff,color:#f5f5f5,stroke-width:2px;",
    "  classDef retry fill:#303030,stroke:#f4d03f,color:#f5f5f5,stroke-width:1px;",
    "  classDef fallback fill:#303030,stroke:#ff8f4f,color:#f5f5f5,stroke-width:1px;",
    ""
  ];

  for (const [name, id] of nodeIds) {
    source.push(`  ${id}["${nodeLabel(name)}"]`);
  }

  source.push("");
  for (const line of lines) {
    const from = nodeIds.get(line.from);
    const to = nodeIds.get(line.to);
    if (!from || !to) continue;
    const label = cleanMermaidText(behaviorLabel(line), "route");
    const arrow = line.isLoopClosing ? "-.->" : "-->";
    source.push(`  ${from} ${arrow}|${label}| ${to}`);
  }

  source.push("");
  for (const line of lines) {
    const from = nodeIds.get(line.from);
    const to = nodeIds.get(line.to);
    const className = TYPE_CLASSES[line.lineType || "NORMAL"] || "normal";
    if (from) source.push(`  class ${from} ${className};`);
    if (to) source.push(`  class ${to} ${className};`);
  }

  return source.join("\n");
}

function nodeShape(node, id) {
  const label = workflowNodeLabel(node);
  if (node.nodeType === "AGENT") return `  ${id}["${label}"]`;
  if (node.nodeType === "HUMAN") return `  ${id}{{"${label}"}}`;
  if (["SPLIT", "MERGE", "INTEGRATION", "TOOL", "CONDITION"].includes(node.nodeType)) return `  ${id}{{"${label}"}}`;
  return `  ${id}["${label}"]`;
}

function mermaidNodeGraphSource(graph) {
  const nodes = graph.nodes || [];
  const connections = graph.connections || [];
  const nodeIds = stableWorkflowNodeIds(nodes);
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const source = [
    "flowchart LR",
    "  classDef agent fill:#303030,stroke:#8ec5ff,color:#f5f5f5,stroke-width:1px;",
    "  classDef humanNode fill:#34313a,stroke:#d7b7ff,color:#f5f5f5,stroke-width:2px;",
    "  classDef split fill:#333333,stroke:#f4d03f,color:#f5f5f5,stroke-width:2px;",
    "  classDef merge fill:#333333,stroke:#49d17d,color:#f5f5f5,stroke-width:2px;",
    "  classDef integration fill:#333333,stroke:#ff8f4f,color:#f5f5f5,stroke-width:2px;",
    "  classDef connector stroke:#5dade2,color:#d8eefc;",
    ""
  ];

  for (const node of nodes) {
    const id = nodeIds.get(node.id);
    if (id) source.push(nodeShape(node, id));
  }

  source.push("");
  for (const connection of connections) {
    const from = nodeIds.get(connection.sourceNodeId);
    const to = nodeIds.get(connection.targetNodeId);
    if (!from || !to) continue;
    const label = cleanMermaidText(ruleLabel(connection.rule, connection.name), "connect");
    const arrow = connection.isLoopClosing ? "-.->" : "-->";
    source.push(`  ${from} ${arrow}|${label}| ${to}`);
  }

  source.push("");
  for (const node of nodes) {
    const id = nodeIds.get(node.id);
    const type = node.nodeType || "AGENT";
    const className = TYPE_CLASSES[type] || "agent";
    if (id) source.push(`  class ${id} ${className};`);
  }

  return source.join("\n");
}

function preservePrompt(canvas) {
  const existingPrompt = canvas.querySelector(".workflow-prompt");
  const promptHasFocus = !!existingPrompt?.contains(document.activeElement);
  const activeTextarea = promptHasFocus ? existingPrompt.querySelector('[data-role="prompt"]') : null;
  const selection = activeTextarea ? {
    start: activeTextarea.selectionStart,
    end: activeTextarea.selectionEnd,
    direction: activeTextarea.selectionDirection
  } : null;
  if (promptHasFocus) existingPrompt.remove();
  return { existingPrompt, promptHasFocus, selection };
}

function restorePrompt(canvas, promptNode, selection) {
  if (!promptNode) return;
  const board = canvas.querySelector(".workflow-board");
  (board || canvas).appendChild(promptNode);
  const textarea = promptNode.querySelector('[data-role="prompt"]');
  if (!textarea) return;
  textarea.focus({ preventScroll: true });
  if (selection) textarea.setSelectionRange(selection.start, selection.end, selection.direction || "none");
}

function addAgentButtonHtml(workflowGraph) {
  return workflowGraph.model === "nodes"
    ? '<button type="button" class="workflow-graph-add-agent" data-workflow-add-agent>Add Agent</button>'
    : "";
}

function installAddAgentButton(canvas, canvasId) {
  const addAgentButton = canvas.querySelector("[data-workflow-add-agent]");
  if (!addAgentButton) return;
  addAgentButton.addEventListener("click", event => {
    event.preventDefault();
    dispatchWorkflowGraphEvent("workflowGraphAddAgent", { canvasId });
  });
}

async function renderMermaid(canvasId, diagram, serial) {
  const canvas = document.getElementById(canvasId);
  const target = canvas?.querySelector("[data-workflow-mermaid-output]");
  if (!target) return;

  const mermaid = ensureMermaid();
  if (!mermaid) {
    target.innerHTML = '<div class="workflow-error">Mermaid renderer did not load.</div>';
    return;
  }

  try {
    const result = await mermaid.render(`workflow-mermaid-${canvasId}-${serial}`, diagram);
    if (serial !== renderSerials.get(canvasId)) return;
    target.innerHTML = result.svg;
    result.bindFunctions?.(target);
    installGraphConnectHandles(canvasId, target);
  } catch (error) {
    target.innerHTML = '<div class="workflow-error">Diagram render failed: ' + esc(error.message || String(error)) + '</div>'
      + '<pre class="workflow-source">' + esc(diagram) + '</pre>';
  }
}

function setGraphConnectMode(target, sourceNodeId) {
  target.dataset.connectSourceNodeId = sourceNodeId || "";
  target.classList.toggle("workflow-connect-mode", !!sourceNodeId);
  const sourceName = connectDraft?.sourceNodeName || "source";
  target.querySelector(".workflow-connect-status")?.remove();
  if (sourceNodeId) {
    const status = document.createElement("div");
    status.className = "workflow-connect-status";
    status.textContent = "Connecting from " + sourceName + " - click target node";
    target.appendChild(status);
  }
  target.querySelectorAll(".workflow-connect-handle").forEach(handle => {
    handle.classList.toggle("active", !!sourceNodeId && handle.dataset.nodeId === sourceNodeId);
  });
  target.querySelectorAll(".workflow-node-hitbox").forEach(hitbox => {
    hitbox.classList.toggle("active", !!sourceNodeId && hitbox.dataset.nodeId !== sourceNodeId);
  });
}

function completeGraphConnection(canvasId, target, targetNode) {
  if (!connectDraft?.sourceNodeId || !targetNode?.id || connectDraft.sourceNodeId === targetNode.id) return;
  dispatchWorkflowGraphEvent("workflowGraphConnectComplete", {
    canvasId,
    sourceNodeId: connectDraft.sourceNodeId,
    sourceNodeName: connectDraft.sourceNodeName,
    targetNodeId: targetNode.id,
    targetNodeName: targetNode.name || targetNode.agentName || targetNode.humanName || "target",
  });
  connectDraft = null;
  setGraphConnectMode(target, "");
}

function installGraphConnectHandles(canvasId, target) {
  const graph = state.workflowGraph || {};
  if (graph.model !== "nodes") return;
  const nodes = graph.nodes || [];
  if (!nodes.length) return;
  const svg = target.querySelector("svg");
  if (!svg) return;

  target.querySelector(".workflow-connect-layer")?.remove();
  const layer = document.createElement("div");
  layer.className = "workflow-connect-layer";
  target.appendChild(layer);

  const nodeIds = stableWorkflowNodeIds(nodes);
  for (const node of nodes) {
    const renderId = nodeIds.get(node.id);
    const nodeElement = renderId ? renderedNodeElement(svg, renderId) : null;
    if (!nodeElement) continue;

    nodeElement.classList.add("workflow-clickable-node");
    if (!nodeElement.dataset.workflowConnectBound) {
      nodeElement.dataset.workflowConnectBound = "true";
      nodeElement.addEventListener("click", event => {
        if (!connectDraft?.sourceNodeId) return;
        event.preventDefault();
        event.stopPropagation();
        const targetNode = nodes.find(item => item.id === nodeElement.dataset.workflowNodeId);
        completeGraphConnection(canvasId, target, targetNode);
      });
    }
    nodeElement.dataset.workflowNodeId = node.id;

    const nodeRect = nodeElement.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (!nodeRect.width || !nodeRect.height) continue;

    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "workflow-connect-handle";
    handle.textContent = "+";
    handle.title = "Start connector from " + (node.name || node.agentName || node.humanName || "this node");
    handle.dataset.nodeId = node.id;
    handle.style.left = (nodeRect.right - targetRect.left - 9 + target.scrollLeft) + "px";
    handle.style.top = (nodeRect.top - targetRect.top + nodeRect.height / 2 - 14 + target.scrollTop) + "px";
    handle.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      connectDraft = {
        canvasId,
        sourceNodeId: node.id,
        sourceNodeName: node.name || node.agentName || node.humanName || "source",
      };
      setGraphConnectMode(target, node.id);
      dispatchWorkflowGraphEvent("workflowGraphConnectStart", connectDraft);
    });
    layer.appendChild(handle);

    const hitbox = document.createElement("button");
    hitbox.type = "button";
    hitbox.className = "workflow-node-hitbox";
    hitbox.title = "Use " + (node.name || node.agentName || node.humanName || "this node") + " as connector target";
    hitbox.dataset.nodeId = node.id;
    hitbox.style.left = (nodeRect.left - targetRect.left + target.scrollLeft) + "px";
    hitbox.style.top = (nodeRect.top - targetRect.top + target.scrollTop) + "px";
    hitbox.style.width = nodeRect.width + "px";
    hitbox.style.height = nodeRect.height + "px";
    hitbox.addEventListener("click", event => {
      if (!connectDraft?.sourceNodeId) return;
      event.preventDefault();
      event.stopPropagation();
      completeGraphConnection(canvasId, target, node);
    });
    layer.appendChild(hitbox);
  }
}

export function renderWorkflowInto(canvasId) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;

  const supportsPrompt = canvasId === "workflowCanvas" || canvasId === "workflowCanvasLarge";
  const { existingPrompt, promptHasFocus, selection } = supportsPrompt ? preservePrompt(canvas) : {};
  const promptHtml = supportsPrompt && !promptHasFocus ? renderPromptBox(canvasId) : "";
  const workflowGraph = state.workflowGraph || { model: "legacy-lines", nodes: [], connections: [], lines: [] };
  const workflowLines = state.workflowLines || [];

  if (workflowGraph.model === "nodes" && !(workflowGraph.nodes || []).length) {
    canvas.innerHTML = '<div class="workflow-board workflow-board-mermaid">'
      + '<div class="workflow-graph mermaid-graph bevel-in">'
      + addAgentButtonHtml(workflowGraph)
      + '<div class="workflow-empty">No active workflow nodes found.</div>'
      + '</div>'
      + promptHtml
      + '</div>';
    installAddAgentButton(canvas, canvasId);
    if (promptHasFocus) restorePrompt(canvas, existingPrompt, selection);
    return;
  }

  if (workflowGraph.model !== "nodes" && !workflowLines.length) {
    canvas.innerHTML = '<div class="workflow-empty">No active workflow lines found.</div>' + promptHtml;
    if (promptHasFocus) restorePrompt(canvas, existingPrompt, selection);
    return;
  }

  const serial = (renderSerials.get(canvasId) || 0) + 1;
  renderSerials.set(canvasId, serial);
  const source = workflowGraph.model === "nodes" ? mermaidNodeGraphSource(workflowGraph) : mermaidSource(workflowLines);
  canvas.innerHTML = '<div class="workflow-board workflow-board-mermaid">'
    + '<div class="workflow-graph mermaid-graph bevel-in">'
    + addAgentButtonHtml(workflowGraph)
    + '<div class="workflow-mermaid-output" data-workflow-mermaid-output></div>'
    + '</div>'
    + promptHtml
    + '</div>';
  installAddAgentButton(canvas, canvasId);

  if (promptHasFocus) restorePrompt(canvas, existingPrompt, selection);
  renderMermaid(canvasId, source, serial);
}

export function drawWorkflowLines(canvasId) {
  const canvas = document.getElementById(canvasId);
  if (!canvas?.querySelector("[data-workflow-mermaid-output]")) return;
  const target = canvas.querySelector("[data-workflow-mermaid-output]");
  if (target) installGraphConnectHandles(canvasId, target);
}
