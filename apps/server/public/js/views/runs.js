import { api } from "../core/api.js";
import { state } from "../core/state.js";
import { esc, setHTML, setText } from "../core/dom.js";
import { updateReports } from "./reports.js";

let selectedSessionId = "";

window.addEventListener("boardroom-session-detail", event => {
  if (event.detail?.sessionId) loadSessionDetail(event.detail.sessionId);
});

export function statusFor(event) {
  if (event.status === "FAILED") return ["FAILED", "ev-FAILED"];
  if (event.status === "COMPLETED") return ["COMPLETED", "ev-COMPLETED"];
  if (event.isOverride) return ["OVERRIDE", "ev-OVERRIDE"];
  if (event.eventType === "LLM_GENERATION") return event.snippet.startsWith("Error") ? ["FAILED", "ev-FAILED"] : ["COMPLETED", "ev-COMPLETED"];
  if (event.eventType === "AGENT_HOP") return event.snippet.startsWith("User:") ? ["USER INPUT", "ev-INPUT"] : ["HANDOVER", "ev-HANDOVER"];
  if (event.eventType === "TOOL_EXECUTION") return event.snippet.startsWith("Error") ? ["FAILED", "ev-FAILED"] : ["TOOL RUN", "ev-TOOL"];
  return [event.eventType, "ev-HANDOVER"];
}

export function renderRuns(targetId, runs = state.lastRuns) {
  const rows = !runs.length
    ? '<tr><td colspan="5">Ledger empty - start a run with F2.</td></tr>'
    : runs.map(event => {
      const pair = statusFor(event);
      const time = new Date(event.time);
      const sessionId = String(event.sessionId || "");
      return '<tr class="run-row" data-action="openRunSession" data-session-id="' + esc(sessionId) + '" title="Open session ' + esc(sessionId) + '">'
        + "<td>" + time.toLocaleDateString() + " " + time.toLocaleTimeString() + "</td>"
        + '<td title="' + esc(sessionId) + '">' + esc(sessionId.slice(0, 8)) + "</td>"
        + '<td class="' + pair[1] + '">' + esc(pair[0]) + "</td>"
        + "<td>" + esc(event.agent) + "</td>"
        + '<td title="' + esc(event.snippet) + '">' + esc(event.snippet) + "</td>"
        + "</tr>";
    }).join("");
  setHTML(targetId, rows);
}

export function renderSessionList() {
  const list = document.getElementById("sessionList");
  if (!list) return;
  const sessions = [];
  const seen = new Set();
  for (const event of state.lastRuns) {
    if (!event.sessionId || seen.has(event.sessionId)) continue;
    seen.add(event.sessionId);
    sessions.push(event);
  }
  list.innerHTML = sessions.length
    ? sessions.map(event => '<button class="session-item ' + (event.sessionId === selectedSessionId ? "active" : "") + '" data-action="loadSessionDetail" data-session-id="' + esc(event.sessionId) + '"><b>' + esc(event.sessionId.slice(0, 8)) + "</b><span>" + esc(statusFor(event)[0]) + " / " + esc(event.agent || "-") + "</span><small>" + esc(new Date(event.time).toLocaleString()) + "</small></button>").join("")
    : '<div class="info-box bevel-in">No sessions found yet.</div>';
  list.onclick = event => {
    const item = event.target.closest(".session-item");
    if (item) loadSessionDetail(item.dataset.sessionId);
  };
}

function outputFileRows(sessionId, outputs) {
  const files = outputs.outputs || [];
  if (!files.length) return '<div class="info-box bevel-in">No task output files found yet.</div>';
  return '<div class="runsbox bevel-in"><table><thead><tr><th>File</th><th>Type</th><th>Bytes</th><th>Updated</th><th></th></tr></thead><tbody>'
    + files.map(file => '<tr>'
      + '<td title="' + esc(file.path) + '">' + esc(file.relativePath || file.name) + "</td>"
      + "<td>" + esc(file.type || "file") + "</td>"
      + "<td>" + esc(String(file.bytes || 0)) + "</td>"
      + "<td>" + esc(new Date(file.updatedAt).toLocaleString()) + "</td>"
      + '<td><a class="mini-btn" target="_blank" href="' + esc(api.sessionFileUrl(sessionId, file.path)) + '">Open</a></td>'
      + "</tr>").join("")
    + "</tbody></table></div>";
}

function taskRows(outputs) {
  const tasks = outputs.tasks || [];
  if (!tasks.length) return '<div class="info-box bevel-in">No workflow tasks found for this session.</div>';
  return '<div class="runsbox bevel-in"><table><thead><tr><th>#</th><th>Agent</th><th>Status</th><th>Branch</th><th>Output</th><th>Artifact</th></tr></thead><tbody>'
    + tasks.map(task => {
      const file = task.outputFile;
      const artifact = task.artifact;
      const artifactPath = artifact?.files?.pdf || artifact?.files?.markdown || artifact?.files?.csv || "";
      return "<tr>"
        + "<td>" + esc(String(task.index)) + "</td>"
        + "<td>" + esc(task.agentName || "-") + "</td>"
        + "<td>" + esc(task.status || "-") + "</td>"
        + '<td title="' + esc(task.branchKey || "") + '">' + esc(task.branchKey || "-") + "</td>"
        + "<td>" + (file?.path ? '<a class="mini-btn" target="_blank" href="' + esc(api.sessionFileUrl(outputs.sessionId, file.path)) + '">Open Output</a>' : esc(task.raw ? "Raw in database" : "-")) + "</td>"
        + '<td title="' + esc(artifactPath) + '">' + (artifactPath ? '<a class="mini-btn" target="_blank" href="' + esc(api.sessionFileUrl(outputs.sessionId, artifactPath)) + '">' + esc(artifactPath.split(/[\\/]/).pop()) + "</a>" : "-") + "</td>"
        + "</tr>";
    }).join("")
    + "</tbody></table></div>";
}

function renderSessionOutputs(sessionId, outputs) {
  return '<div class="session-output-browser">'
    + '<h4>Session Outputs</h4>'
    + '<p>Every stage output that Boardroom saved for this run. Future runs write one readable file per agent task here.</p>'
    + outputFileRows(sessionId, outputs)
    + '<h4>Task Map</h4>'
    + taskRows({ ...outputs, sessionId })
    + "</div>";
}

function nodeTitle(message, index) {
  if (message.role === "assistant") return "Node " + String(index + 1) + " - " + (message.name || "Assistant");
  return String(message.role || "message").toUpperCase();
}

function renderSessionTranscript(history) {
  const messages = (history.messages || []).filter(message => String(message.content || "").trim());
  if (!messages.length) return '<div class="info-box bevel-in">No conversation output found yet.</div>';
  const assistantMessages = messages.filter(message => message.role === "assistant");
  const displayMessages = assistantMessages.length ? assistantMessages : messages;
  return '<div class="session-transcript">'
    + displayMessages.map((message, index) => {
      const content = String(message.content || "").trim();
      return '<section class="session-transcript-block bevel-in">'
        + '<div class="session-transcript-title">' + esc(nodeTitle(message, index)) + '</div>'
        + '<div class="session-transcript-rule"></div>'
        + '<pre class="session-transcript-response">' + esc(content) + '</pre>'
        + '<div class="session-transcript-rule"></div>'
        + '</section>';
    }).join("")
    + "</div>";
}

export async function loadSessionDetail(sessionId) {
  selectedSessionId = sessionId;
  renderSessionList();
  const statusEl = document.getElementById("sessionDetailStatus");
  const output = document.getElementById("sessionDetailOutput");
  if (!statusEl || !output) return;
  try {
    statusEl.textContent = "Loading session " + sessionId.slice(0, 8) + "...";
    const [status, history, outputs] = await Promise.all([
      api.sessionStatus(sessionId),
      api.sessionHistory(sessionId),
      api.sessionOutputs(sessionId),
    ]);
    statusEl.textContent = "Session " + sessionId.slice(0, 8) + (status.running ? " is running." : " is complete.");
    output.innerHTML = renderSessionOutputs(sessionId, outputs)
      + '<h4>Conversation By Node</h4>'
      + renderSessionTranscript(history)
      + '<details class="session-raw-ledger"><summary>Raw Ledger JSON</summary><pre class="session-json">' + esc(JSON.stringify({ status, messages: history.messages || [] }, null, 2)) + "</pre></details>";
  } catch (error) {
    statusEl.textContent = "Session load failed: " + error.message;
    output.textContent = "";
  }
}

export async function refreshRuns() {
  try {
    state.lastRuns = await api.runs();
    setHTML("sysServer", '<span class="ok">ONLINE</span>');
    setText("sysHealth", "All Systems Operational");
    document.getElementById("sysHealth").className = "ok";
    renderRuns("runsBody");
    renderRuns("runsTabBody");
    renderSessionList();
    updateReports();
  } catch (error) {
    setText("sysHealth", "Degraded: " + error.message);
    document.getElementById("sysHealth").className = "bad";
  }
}
