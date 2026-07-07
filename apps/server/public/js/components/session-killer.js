import { api } from "../core/api.js";
import { $, esc, prettyName } from "../core/dom.js";
import { refreshRuns } from "../views/runs.js";

let loadedSessions = [];

function ensureShell() {
  let shell = $("#sessionKillBackdrop");
  if (shell) return shell;
  document.body.insertAdjacentHTML("beforeend",
    '<div class="agent-picker-backdrop" id="sessionKillBackdrop">' +
      '<div class="session-killer bevel-out">' +
        '<div class="panel-title">Kill Active Session</div>' +
        '<div class="session-kill-list bevel-in" id="sessionKillList">Loading active sessions...</div>' +
        '<div class="workflow-launch-actions">' +
          '<button class="mini-btn" data-action="closeSessionKiller">Close</button>' +
          '<span id="sessionKillStatus" class="editor-status">Ready.</span>' +
        '</div>' +
      '</div>' +
    '</div>');
  return $("#sessionKillBackdrop");
}

function setStatus(message, bad = false) {
  const el = $("#sessionKillStatus");
  if (!el) return;
  el.textContent = message;
  el.className = "editor-status" + (bad ? " bad" : "");
}

function renderSessions() {
  const list = $("#sessionKillList");
  if (!list) return;
  list.innerHTML = loadedSessions.length
    ? loadedSessions.map(session => {
      const fullId = String(session.sessionId || "");
      return '<button class="session-kill-item" data-action="killSelectedSession" data-session-id="' + esc(fullId) + '">' +
        '<b>' + esc(fullId.slice(0, 8)) + '</b>' +
        '<span>' + esc(prettyName(session.agent || "workflow")) + ' / ' + esc(session.mode || "-") + '</span>' +
        '<small title="' + esc(fullId) + '">' + esc(fullId) + '</small>' +
      '</button>';
    }).join("")
    : '<div class="info-box bevel-in">No active sessions are running right now.</div>';
}

export async function openSessionKiller() {
  const shell = ensureShell();
  if (!shell) return;
  shell.classList.add("on");
  setStatus("Loading active sessions...");
  try {
    const result = await api.activeSessions();
    loadedSessions = result.sessions || [];
    renderSessions();
    setStatus(loadedSessions.length ? "Choose a session to kill." : "No active sessions.");
  } catch (error) {
    loadedSessions = [];
    renderSessions();
    setStatus("Failed to load sessions: " + error.message, true);
  }
}

export function closeSessionKiller() {
  $("#sessionKillBackdrop")?.classList.remove("on");
}

export async function killSelectedSession(source) {
  const sessionId = source?.dataset?.sessionId || "";
  if (!sessionId) return setStatus("Missing session id.", true);
  try {
    setStatus("Killing session " + sessionId.slice(0, 8) + "...");
    const result = await api.godKill(sessionId);
    setStatus(result.message || "Kill command sent.");
    await refreshRuns();
    const active = await api.activeSessions();
    loadedSessions = active.sessions || [];
    renderSessions();
  } catch (error) {
    setStatus("Kill failed: " + error.message, true);
  }
}
