import { state } from "../core/state.js";
import { esc, prettyName } from "../core/dom.js";
import { renderPromptBox } from "./prompt-console.js";

const ROUTE_COLORS = {
  forward: '#5dade2',
  complete: '#2ecc40',
  loop: '#f4d03f',
  split: '#8ec5ff',
  merge: '#49d17d',
  retry: '#f4d03f',
  fallback: '#ff8f4f'
};

function agentByName(name) {
  return state.agents.find(agent => agent.name === name);
}

export function ruleLabel(rule, fallback) {
  const rules = Array.isArray(rule) ? rule : [rule];
  const labels = rules
    .filter(Boolean)
    .map(r => r?.operator === 'ALWAYS' ? 'ANY OUTPUT' : (r.value !== undefined && r.value !== null ? String(r.value) : ''))
    .filter(Boolean);
  return labels.length ? labels.join(' + ') : fallback;
}

function lineTitle(line) {
  return '[' + (line.lineType || 'NORMAL') + '] ' + line.from + ' -> ' + line.to + ': ' + behaviorLabel(line);
}

function behaviorLabel(line) {
  const type = line.lineType || 'NORMAL';
  const base = ruleLabel(line.rule, line.name);
  const artifact = line.artifactOperation ? ' + BOARDROOM ' + String(line.artifactOperation).replace(/_/g, ' ') : '';
  if (type === 'SPLIT') return 'SPLIT ' + (line.splitGroup || base) + artifact;
  if (type === 'MERGE') return 'MERGE ' + (line.mergeGroup || base) + artifact;
  if (type === 'RETRY') return 'RETRY ' + base;
  if (type === 'FALLBACK') return 'FALLBACK ' + base;
  return base + artifact;
}

function routeColor(line, fallbackClass) {
  const type = String(line.lineType || '').toLowerCase();
  return ROUTE_COLORS[type] || ROUTE_COLORS[fallbackClass] || ROUTE_COLORS.forward;
}

function hasPath(start, target, lines, skipId) {
  const seen = new Set();
  const stack = [start];
  while (stack.length) {
    const current = stack.pop();
    if (current === target) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const line of lines) {
      if (line.id !== skipId && line.from === current) stack.push(line.to);
    }
  }
  return false;
}

const REVISION_RULE_VALUES = new Set([
  'REJECTED',
  'REVISION',
  'REVISE',
  'RETRY',
  'NEEDS_CHANGES',
  'CHANGES_REQUESTED',
  'FAILED_REVIEW',
  'FIX_REQUIRED'
]);

function ruleValues(rule) {
  const rules = Array.isArray(rule) ? rule : [rule];
  return rules
    .filter(Boolean)
    .map(r => r.value !== undefined && r.value !== null ? String(r.value).toUpperCase().trim() : '')
    .filter(Boolean);
}

function isRevisionLine(line) {
  if (line.lineType === 'RETRY') return true;
  if (line.from === line.to) return true;
  const values = ruleValues(line.rule);
  if (values.some(value => REVISION_RULE_VALUES.has(value))) return true;
  const name = String(line.name || '').toUpperCase();
  return name.includes('REVISION') || name.includes('REJECT') || name.includes('RETRY');
}

function splitWorkflowLines(lines) {
  const semanticLoopbacks = lines.filter(isRevisionLine);
  const semanticLoopIds = new Set(semanticLoopbacks.map(line => line.id));
  const candidateForward = lines.filter(line => !semanticLoopIds.has(line.id));
  const structuralLoopbacks = candidateForward.filter(line => line.from === line.to || hasPath(line.to, line.from, candidateForward, line.id));
  const loopIds = new Set([...semanticLoopbacks, ...structuralLoopbacks].map(line => line.id));
  return {
    forward: lines.filter(line => !loopIds.has(line.id)),
    loopbacks: lines.filter(line => loopIds.has(line.id))
  };
}

function computeLevels(lines) {
  const names = new Set();
  const incoming = new Map();
  const outgoing = new Map();

  for (const line of lines) {
    names.add(line.from);
    names.add(line.to);
    incoming.set(line.to, (incoming.get(line.to) || 0) + 1);
    outgoing.set(line.from, (outgoing.get(line.from) || 0) + 1);
  }

  let entries = Array.from(names).filter(name => outgoing.has(name) && !incoming.has(name)).sort();
  if (!entries.length && lines[0]) entries = [lines[0].from];

  const levelByName = new Map(entries.map(name => [name, 0]));
  for (let i = 0; i < names.size * names.size; i++) {
    let changed = false;
    for (const line of lines) {
      if (!levelByName.has(line.from)) continue;
      const nextLevel = levelByName.get(line.from) + 1;
      if (!levelByName.has(line.to) || levelByName.get(line.to) < nextLevel) {
        levelByName.set(line.to, nextLevel);
        changed = true;
      }
    }
    if (!changed) break;
  }

  for (const name of names) {
    if (!levelByName.has(name)) levelByName.set(name, 0);
  }

  const maxLevel = Math.max(0, ...levelByName.values());
  return Array.from({ length: maxLevel + 1 }, (_, level) => Array.from(levelByName)
    .filter(pair => pair[1] === level)
    .map(pair => pair[0])
    .sort());
}

function renderWorkflowNode(name, outgoing) {
  const agent = agentByName(name);
  const status = agent?.status || 'UNKNOWN';
  const edgeHtml = outgoing.length
    ? '<div class="nodeedges">' + outgoing.map(line => '<span class="nodeedge" title="' + esc(lineTitle(line)) + '">' + esc(behaviorLabel(line)) + ' &rarr; ' + esc(prettyName(line.to)) + '</span>').join('') + '</div>'
    : '<small>terminal</small>';

  return '<div class="flownode ' + (status === 'BUSY' ? 'busy' : '') + '" data-node="' + esc(name) + '" title="' + esc(agent?.model || 'No agent metadata') + '">'
    + esc(prettyName(name))
    + '<small>' + esc(agent?.provider || 'unknown') + ' / ' + esc(status) + '</small>'
    + edgeHtml
    + '</div>';
}

function routeSpace(split) {
  return Math.max(122, Math.min(300, 58 + split.forward.length * 32));
}

function labelWidth(text) {
  return Math.max(62, Math.min(170, text.length * 6 + 22));
}

function svgLabel(text, x, y, color, className) {
  const width = labelWidth(text);
  const safeText = esc(text.length > 24 ? text.slice(0, 22) + '..' : text);
  return '<g class="' + className + '"><rect x="' + (x - width / 2) + '" y="' + (y - 13) + '" width="' + width + '" height="18" rx="2"></rect><text x="' + x + '" y="' + y + '" fill="' + color + '" font-size="10" text-anchor="middle">' + safeText + '</text></g>';
}

function markerDefs(canvasId) {
  return '<defs>'
    + '<marker id="arrowHead-' + canvasId + '" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="' + ROUTE_COLORS.forward + '"></path></marker>'
    + '<marker id="completeHead-' + canvasId + '" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="' + ROUTE_COLORS.complete + '"></path></marker>'
    + '<marker id="loopHead-' + canvasId + '" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="' + ROUTE_COLORS.loop + '"></path></marker>'
    + '</defs>';
}

function restorePromptAfterRefresh(canvas, promptNode, selection) {
  if (!promptNode) return;
  const board = canvas.querySelector('.workflow-board');
  (board || canvas).appendChild(promptNode);
  const textarea = promptNode.querySelector('[data-role="prompt"]');
  if (!textarea) return;
  textarea.focus({ preventScroll: true });
  if (selection) textarea.setSelectionRange(selection.start, selection.end, selection.direction || 'none');
}

export function renderWorkflowInto(canvasId) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;

  const supportsPrompt = canvasId === 'workflowCanvas' || canvasId === 'workflowCanvasLarge';
  const existingPrompt = supportsPrompt ? canvas.querySelector('.workflow-prompt') : null;
  const promptHasFocus = !!existingPrompt?.contains(document.activeElement);
  const activeTextarea = promptHasFocus ? existingPrompt.querySelector('[data-role="prompt"]') : null;
  const selection = activeTextarea ? {
    start: activeTextarea.selectionStart,
    end: activeTextarea.selectionEnd,
    direction: activeTextarea.selectionDirection
  } : null;
  if (promptHasFocus) existingPrompt.remove();

  const workflowLines = state.workflowLines;
  const promptHtml = supportsPrompt && !promptHasFocus ? renderPromptBox(canvasId) : '';
  if (!workflowLines.length) {
    canvas.innerHTML = '<div class="workflow-empty">No active workflow lines found.</div>' + promptHtml;
    if (promptHasFocus) restorePromptAfterRefresh(canvas, existingPrompt, selection);
    return;
  }

  const split = splitWorkflowLines(workflowLines);
  const forward = split.forward;
  const levels = computeLevels(forward.length ? forward : workflowLines);
  const stageCount = Math.max(1, levels.length);
  const levelHtml = levels.map((names, index) => '<div class="flowlevel"><div class="flowlevel-title">Stage ' + (index + 1) + '</div>' + names.map(name => renderWorkflowNode(name, forward.filter(line => line.from === name))).join('') + '</div>').join('');
  const routes = routeSpace(split);
  const loopSpace = split.loopbacks.length ? Math.max(82, split.loopbacks.length * 32 + 42) : 54;
  const graphStyle = '--route-space:' + routes + 'px; --loop-space:' + loopSpace + 'px; --stage-count:' + stageCount + ';';

  canvas.innerHTML = '<div class="workflow-board" style="--stage-count:' + stageCount + ';"><div class="workflow-graph bevel-in" style="' + graphStyle + '">'
    + '<svg class="workflow-svg">' + markerDefs(canvasId) + '</svg>'
    + '<div class="workflow-route-title">Forward / Completion Routes</div>'
    + '<div class="workflow-loop-title">Revision Routes</div>'
    + '<div class="workflow-levels">' + levelHtml + '</div>'
    + '</div>' + promptHtml + '</div>';
  if (promptHasFocus) restorePromptAfterRefresh(canvas, existingPrompt, selection);

  setTimeout(() => drawWorkflowLines(canvasId), 50);
}

export function drawWorkflowLines(canvasId) {
  const canvas = document.getElementById(canvasId);
  const graph = canvas?.querySelector('.workflow-graph');
  const svg = graph?.querySelector('.workflow-svg');
  if (!graph || !svg) return;

  const split = splitWorkflowLines(state.workflowLines);
  const levels = computeLevels(split.forward.length ? split.forward : state.workflowLines);
  const levelByName = new Map();
  levels.forEach((names, level) => names.forEach(name => levelByName.set(name, level)));

  const rect = graph.getBoundingClientRect();
  const stageRects = Array.from(graph.querySelectorAll('.flowlevel')).map(el => {
    const r = el.getBoundingClientRect();
    return { left: r.left - rect.left, right: r.right - rect.left, top: r.top - rect.top, bottom: r.bottom - rect.top };
  });
  const nodeRects = Array.from(graph.querySelectorAll('.flownode')).map(el => {
    const r = el.getBoundingClientRect();
    return { top: r.top - rect.top, bottom: r.bottom - rect.top, mid: r.top - rect.top + r.height / 2 };
  });
  const nodeTop = nodeRects.length ? Math.min(...nodeRects.map(r => r.top)) : rect.height / 2;
  const nodeBottom = nodeRects.length ? Math.max(...nodeRects.map(r => r.bottom)) : rect.height / 2;
  const upperBaseY = Math.max(34, nodeTop - 42);
  const lowerBaseY = Math.min(rect.height - 34, nodeBottom + 42);
  let paths = markerDefs(canvasId);

  function point(nodeName, side) {
    const el = graph.querySelector('[data-node="' + CSS.escape(nodeName) + '"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const local = {
      left: r.left - rect.left,
      right: r.right - rect.left,
      top: r.top - rect.top,
      bottom: r.bottom - rect.top,
      midX: r.left - rect.left + r.width / 2,
      midY: r.top - rect.top + r.height / 2
    };
    if (side === 'top') return { x: local.midX, y: local.top };
    if (side === 'bottom') return { x: local.midX, y: local.bottom };
    return {
      x: side === 'left' ? local.left : local.right,
      y: local.midY
    };
  }

  function channelBetween(leftLevel, rightLevel, fallbackX) {
    const left = stageRects[leftLevel];
    const right = stageRects[rightLevel];
    if (left && right) return (left.right + right.left) / 2;
    return fallbackX;
  }

  function bundleIndexes(lines, keyForLine) {
    const counts = new Map();
    return lines.map(line => {
      const key = keyForLine(line);
      const next = counts.get(key) || 0;
      counts.set(key, next + 1);
      return next;
    });
  }

  function pathD(points) {
    const clean = [];
    for (const point of points) {
      const last = clean[clean.length - 1];
      if (!last || last.x !== point.x || last.y !== point.y) clean.push(point);
    }
    return clean.map((point, index) => (index ? ' L' : 'M') + point.x + ',' + point.y).join('');
  }

  const forwardIndexes = bundleIndexes(split.forward, line => {
    const fromLevel = levelByName.get(line.from) ?? 0;
    return fromLevel + ':out';
  });
  const sourceCounts = new Map();
  const targetCounts = new Map();
  split.forward.forEach(line => {
    sourceCounts.set(line.from, (sourceCounts.get(line.from) || 0) + 1);
    targetCounts.set(line.to, (targetCounts.get(line.to) || 0) + 1);
  });
  const sourceSeen = new Map();
  const targetSeen = new Map();
  function nextPortOffset(seen, counts, key) {
    const index = seen.get(key) || 0;
    seen.set(key, index + 1);
    return (index - ((counts.get(key) || 1) - 1) / 2) * 14;
  }

  split.forward.forEach((line, index) => {
    const a = point(line.from, 'right');
    const b = point(line.to, 'left');
    if (!a || !b) return;
    a.y += nextPortOffset(sourceSeen, sourceCounts, line.from);
    b.y += nextPortOffset(targetSeen, targetCounts, line.to);

    const fromLevel = levelByName.get(line.from) ?? 0;
    const toLevel = levelByName.get(line.to) ?? fromLevel + 1;
    const firstChannel = channelBetween(fromLevel, Math.min(fromLevel + 1, stageRects.length - 1), a.x + 24);
    const lastChannel = channelBetween(Math.max(toLevel - 1, 0), toLevel, b.x - 24);
    const isAdjacentMainRoad = toLevel === fromLevel + 1;
    const laneY = upperBaseY + forwardIndexes[index] * 15;
    const label = behaviorLabel(line);
    const routeClass = line.isLoopClosing ? 'complete' : 'forward';
    const stroke = routeColor(line, routeClass);
    const marker = routeClass === 'complete' ? 'completeHead-' : 'arrowHead-';
    const directX = isAdjacentMainRoad ? a.x + 18 : firstChannel;
    const d = isAdjacentMainRoad
      ? pathD([
        { x: a.x, y: a.y },
        { x: directX, y: a.y },
        { x: directX, y: b.y },
        { x: b.x, y: b.y }
      ])
      : pathD([
        { x: a.x, y: a.y },
        { x: firstChannel, y: a.y },
        { x: firstChannel, y: laneY },
        { x: lastChannel, y: laneY },
        { x: lastChannel, y: b.y },
        { x: b.x, y: b.y }
      ]);
    const labelX = isAdjacentMainRoad
      ? Math.max(Math.min((a.x + b.x) / 2, rect.width - 92), 92)
      : Math.max(Math.min((firstChannel + lastChannel) / 2, rect.width - 92), 92);
    const labelY = isAdjacentMainRoad ? Math.min(a.y, b.y) - 9 : laneY - 7;

    paths += '<path class="workflow-path ' + routeClass + '" d="' + d + '" stroke="' + stroke + '" stroke-width="2" fill="none" marker-end="url(#' + marker + canvasId + ')"></path>'
      + svgLabel(label, labelX, labelY, stroke, 'workflow-label ' + (line.lineType || routeClass).toLowerCase() + '-label');
  });

  const loopIndexes = bundleIndexes(split.loopbacks, line => {
    const fromLevel = levelByName.get(line.from) ?? 0;
    const toLevel = levelByName.get(line.to) ?? fromLevel;
    return Math.min(fromLevel, toLevel) + '<' + Math.max(fromLevel, toLevel);
  });

  split.loopbacks.forEach((line, index) => {
    const a = point(line.from, 'bottom');
    const b = point(line.to, 'bottom');
    if (!a || !b) return;

    const laneY = Math.max(lowerBaseY + loopIndexes[index] * 15, nodeBottom + 18);
    const label = behaviorLabel(line);
    const labelX = Math.max(Math.min((a.x + b.x) / 2, rect.width - 92), 92);
    const d = pathD([
      { x: a.x, y: a.y },
      { x: a.x, y: laneY },
      { x: b.x, y: laneY },
      { x: b.x, y: b.y }
    ]);

    paths += '<path class="workflow-path loop" d="' + d + '" stroke="' + ROUTE_COLORS.loop + '" stroke-width="2" stroke-dasharray="8 5" fill="none" marker-end="url(#loopHead-' + canvasId + ')"></path>'
      + svgLabel(label, labelX, laneY - 7, routeColor(line, 'loop'), 'workflow-label ' + (line.lineType || 'loop').toLowerCase() + '-label');
  });

  svg.innerHTML = paths;
}
