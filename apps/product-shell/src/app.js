const API_BASE = localStorage.getItem("purpleLayersApiBase") || "http://localhost:3002";

let mobileState = {
  agents: [],
  humanTasks: [],
  selectedAgentName: "",
  selectedOutputAgentName: "",
  currentSessionId: localStorage.getItem("purpleLayersLastSessionId") || "",
  outputs: null,
  promptMode: "normal",
  activeHumanTaskId: "",
  status: ""
};

const PENDING_TASKS_AUTO_REFRESH_MS = 8_000;
const SUPPORT_EMAIL = "support@purplelayers.com";
const MOBILE_LOGGED_OUT_KEY = "purpleLayersLoggedOut";
let pendingTasksAutoRefreshId = null;

async function api(path, fallback, options = {}) {
  try {
    const response = await fetch(API_BASE + path, options);
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) throw new Error(data?.error || response.statusText);
    return data;
  } catch (error) {
    if (fallback !== undefined) return fallback;
    throw error;
  }
}

function post(path, body) {
  return api(path, undefined, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {})
  });
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[c]));
}

async function loadMobileData() {
  const agents = await api("/api/agents", []);
  mobileState.agents = Array.isArray(agents) ? agents : [];
  await loadMobileTasks();
  if (!mobileState.selectedAgentName && mobileState.agents[0]) mobileState.selectedAgentName = mobileState.agents[0].name;
  if (!mobileState.selectedOutputAgentName && mobileState.agents[0]) mobileState.selectedOutputAgentName = mobileState.agents[0].name;
  if (mobileState.currentSessionId) {
    mobileState.outputs = await api(`/api/sessions/${encodeURIComponent(mobileState.currentSessionId)}/outputs`, null);
  }
}

async function loadMobileTasks() {
  const tasks = await api("/api/data-hub/human-tasks", { humanTasks: [] });
  mobileState.humanTasks = tasks.humanTasks || [];
}

function waitingTasks() {
  return (mobileState.humanTasks || []).filter(task => task.status === "WAITING_WORKFLOW");
}

function needsPromptTask() {
  return waitingTasks().find(task => String(task.actionType || "").includes("RESPOND") || /prompt|respond|input/i.test(`${task.title} ${task.description}`));
}

function mobileTaskRows() {
  const tasks = waitingTasks();
  if (!tasks.length) return `<div class="mobile-empty">No pending human input right now.</div>`;
  return tasks.map(task => {
    const promptish = /prompt|respond|input/i.test(`${task.title} ${task.description}`);
    return `<article class="task-card ${promptish ? "needs-prompt" : ""}">
      <div>
        <b>${esc(task.title)}</b>
        <p>${esc(task.description || "Workflow is waiting for your decision.")}</p>
        <small>${esc(task.assigneeHumanAgent?.displayName || "Unassigned")} · ${esc(task.sessionId ? task.sessionId.slice(0, 8) : "-")}</small>
      </div>
      <div class="task-actions">
        <button class="task-decision task-yes" data-task-approve="${esc(task.id)}" aria-label="Yes" title="Yes"><span aria-hidden="true">✓</span></button>
        <button class="task-decision task-no" data-task-reject="${esc(task.id)}" aria-label="No" title="No"><span aria-hidden="true">✕</span></button>
        <button data-task-prompt="${esc(task.id)}">Prompt</button>
      </div>
    </article>`;
  }).join("");
}

function latestRawOutput() {
  const tasks = mobileState.outputs?.tasks || [];
  const withRaw = [...tasks].reverse().find(task => task.raw || task.artifact || task.outputFile);
  return withRaw?.raw || (withRaw?.artifact ? JSON.stringify(withRaw.artifact, null, 2) : "No output yet.");
}

function outputFiles() {
  const files = [...(mobileState.outputs?.outputs || []), ...(mobileState.outputs?.exchanges || [])];
  return files.filter(file => ["image", "html", "pdf", "csv", "markdown", "mermaid", "json"].includes(file.type));
}

function previewForFile(file) {
  const src = `${API_BASE}/api/sessions/${encodeURIComponent(mobileState.currentSessionId)}/file?path=${encodeURIComponent(file.path)}`;
  if (file.type === "image") return `<button class="preview-tile image-preview" data-preview-src="${esc(src)}" data-preview-title="${esc(file.name)}"><img src="${esc(src)}" alt="${esc(file.name)}"><span>${esc(file.name)}</span></button>`;
  if (file.type === "pdf") return `<button class="preview-tile" data-preview-src="${esc(src)}" data-preview-title="${esc(file.name)}"><b>PDF</b><span>${esc(file.name)}</span></button>`;
  if (file.type === "csv") return `<button class="preview-tile" data-preview-src="${esc(src)}" data-preview-title="${esc(file.name)}"><b>CSV</b><span>${esc(file.name)}</span></button>`;
  if (file.type === "html") return `<button class="preview-tile" data-preview-src="${esc(src)}" data-preview-title="${esc(file.name)}"><b>HTML</b><span>${esc(file.name)}</span></button>`;
  return `<button class="preview-tile" data-preview-src="${esc(src)}" data-preview-title="${esc(file.name)}"><b>${esc(file.type)}</b><span>${esc(file.name)}</span></button>`;
}

function mobileOutputHtml() {
  const files = outputFiles();
  const outputText = latestRawOutput();
  const outputClass = outputText === "No output yet." ? "mobile-output-text is-placeholder" : "mobile-output-text";
  return `${files.length ? `<div class="output-preview-list">${files.slice(0, 6).map(previewForFile).join("")}</div>` : ""}
  <pre class="${outputClass}">${esc(outputText)}</pre>`;
}

function mobileShell() {
  return `<main class="mobile-app">
    <header class="mobile-top">
      <div><span>Purple Layers</span><h1>Company</h1></div>
      <div class="mobile-menu-wrap">
        <button class="mobile-menu-button" type="button" data-mobile-menu-toggle aria-label="Open account menu">...</button>
        <div class="mobile-account-menu" data-mobile-account-menu>
          <button type="button" data-mobile-support>Support</button>
          <button type="button" data-mobile-logout>Logout</button>
        </div>
      </div>
    </header>

    <section class="mobile-panel prompt-panel">
      <div class="panel-mini-title">Prompt</div>
      <div class="mobile-composer">
        <textarea id="mobilePrompt" placeholder="Write your prompt or workflow response..."></textarea>
        <div class="composer-buttons">
          <button class="primary" data-send-prompt>Send Prompt</button>
          <button data-send-output-to>Send Output To</button>
        </div>
      </div>
    </section>

    <section class="mobile-panel tasks-panel">
      <div class="panel-title-row"><b>Pending Tasks</b><span data-pending-task-count>${waitingTasks().length}</span></div>
      <div class="task-list" data-pending-task-list>${mobileTaskRows()}</div>
    </section>

    <section class="mobile-panel output-panel">
      <div class="panel-title-row"><b>Output</b></div>
      ${mobileOutputHtml()}
    </section>
  </main>
  <div id="mobileModalRoot"></div>`;
}

function mobileLoggedOutShell() {
  return `<main class="mobile-app">
    <header class="mobile-top">
      <div><span>Purple Layers</span><h1>Company</h1></div>
    </header>
    <section class="mobile-panel signed-out-panel">
      <div class="panel-mini-title">Signed out</div>
      <p>You are logged out.</p>
      <button class="primary" type="button" data-mobile-sign-in>Sign in</button>
    </section>
  </main>
  <div id="mobileModalRoot"></div>`;
}

function agentDialog(mode) {
  const title = mode === "output" ? "Send output to who?" : "Send prompt to who?";
  const buttons = mobileState.agents.map(agent => `<button class="agent-pick" data-agent-choice="${esc(agent.name)}" data-agent-mode="${esc(mode)}"><b>${esc(agent.name)}</b><small>${esc(agent.provider)} / ${esc(agent.model)}</small></button>`).join("");
  return `<div class="modal-backdrop" data-close-modal><section class="mobile-modal" data-modal-card>
    <div class="modal-head"><b>${esc(title)}</b><button data-close-modal>Close</button></div>
    <div class="agent-grid">${buttons || `<div class="mobile-empty">No agents loaded.</div>`}</div>
  </section></div>`;
}

function yesNoDialog(taskId, label) {
  return `<div class="modal-backdrop" data-close-modal><section class="mobile-modal small" data-modal-card>
    <div class="modal-head"><b>${esc(label)}</b><button data-close-modal>Close</button></div>
    <p>Send this decision and resume the workflow?</p>
    <div class="modal-actions">
      <button class="primary" data-confirm-task="${esc(taskId)}" data-confirm-action="${label === "Yes" ? "APPROVE" : "RESPOND"}">${esc(label)}</button>
      <button data-close-modal>Cancel</button>
    </div>
  </section></div>`;
}

function taskPromptDialog(taskId) {
  return `<div class="modal-backdrop" data-close-modal><section class="mobile-modal small" data-modal-card>
    <div class="modal-head"><b>Task Response</b><button data-close-modal>Close</button></div>
    <label class="task-response-field">Response<textarea id="taskResponseText" placeholder="Write your workflow response..."></textarea></label>
    <div class="modal-actions">
      <button class="primary" data-send-task-response="${esc(taskId)}">Send Response</button>
      <button data-close-modal>Cancel</button>
    </div>
  </section></div>`;
}

function fullOutputDialog() {
  const files = outputFiles();
  return `<div class="modal-backdrop output-backdrop"><section class="full-output-modal" data-modal-card>
    <div class="modal-head"><b>Full Output</b><button data-close-modal>Close</button></div>
    <div class="full-output-scroll">
      <div class="output-preview-list large">${files.map(previewForFile).join("")}</div>
      <pre class="full-output-text">${esc(latestRawOutput())}</pre>
    </div>
  </section></div>`;
}

function previewDialog(src, title) {
  const isImage = /\.(svg|png|jpe?g|gif|webp)$/i.test(src.split("?")[0]) || src.includes(".svg") || src.includes(".png");
  return `<div class="modal-backdrop output-backdrop"><section class="full-output-modal" data-modal-card>
    <div class="modal-head"><b>${esc(title || "Preview")}</b><button data-close-modal>Close</button></div>
    <div class="full-output-scroll preview-frame">${isImage ? `<img src="${esc(src)}" alt="${esc(title)}">` : `<iframe src="${esc(src)}"></iframe>`}</div>
  </section></div>`;
}

function showModal(html) {
  const root = document.getElementById("mobileModalRoot");
  if (root) root.innerHTML = html;
}

function closeModal() {
  const root = document.getElementById("mobileModalRoot");
  if (root) root.innerHTML = "";
}

async function logoutMobile() {
  localStorage.setItem(MOBILE_LOGGED_OUT_KEY, "1");
  localStorage.removeItem("purpleLayersLastSessionId");
  mobileState = {
    agents: [],
    humanTasks: [],
    selectedAgentName: "",
    selectedOutputAgentName: "",
    currentSessionId: "",
    outputs: null,
    promptMode: "normal",
    activeHumanTaskId: "",
    status: ""
  };
  await renderMobile();
}

async function renderMobile() {
  localStorage.setItem("purpleLayersRole", "worker");
  if (localStorage.getItem(MOBILE_LOGGED_OUT_KEY) === "1") {
    document.getElementById("app").innerHTML = mobileLoggedOutShell();
    bindMobileEvents();
    return;
  }
  await loadMobileData();
  document.getElementById("app").innerHTML = mobileShell();
  bindMobileEvents();
}

async function refreshPendingTasks() {
  await loadMobileTasks();
  const count = document.querySelector("[data-pending-task-count]");
  const list = document.querySelector("[data-pending-task-list]");
  if (count) count.textContent = String(waitingTasks().length);
  if (list) {
    list.innerHTML = mobileTaskRows();
    bindMobileTaskEvents(list);
  }
}

function startPendingTasksAutoRefresh() {
  if (pendingTasksAutoRefreshId) return;
  pendingTasksAutoRefreshId = setInterval(async () => {
    if (localStorage.getItem(MOBILE_LOGGED_OUT_KEY) === "1") return;
    try {
      await refreshPendingTasks();
    } catch (error) {
      console.warn("Pending tasks refresh failed", error);
    }
  }, PENDING_TASKS_AUTO_REFRESH_MS);
}

function bindMobileEvents() {
  document.querySelector("[data-send-prompt]")?.addEventListener("click", () => showModal(agentDialog("prompt")));
  document.querySelector("[data-send-output-to]")?.addEventListener("click", () => showModal(agentDialog("output")));
  bindMobileTaskEvents(document);
  const app = document.getElementById("app");
  app?.removeEventListener("click", handleMobileClick);
  app?.addEventListener("click", handleMobileClick);
}

function bindMobileTaskEvents(root) {
  root.querySelectorAll("[data-task-approve]").forEach(button => {
    button.addEventListener("click", () => showModal(yesNoDialog(button.dataset.taskApprove, "Yes")));
  });
  root.querySelectorAll("[data-task-reject]").forEach(button => {
    button.addEventListener("click", () => showModal(yesNoDialog(button.dataset.taskReject, "No")));
  });
  root.querySelectorAll("[data-task-prompt]").forEach(button => {
    button.addEventListener("click", () => showModal(taskPromptDialog(button.dataset.taskPrompt)));
  });
}

async function handleMobileClick(event) {
  const menuToggle = event.target.closest("[data-mobile-menu-toggle]");
  if (menuToggle) {
    document.querySelector("[data-mobile-account-menu]")?.classList.toggle("open");
    return;
  }

  if (event.target.closest("[data-mobile-support]")) {
    document.querySelector("[data-mobile-account-menu]")?.classList.remove("open");
    window.location.href = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Purple Layers support")}`;
    return;
  }

  if (event.target.closest("[data-mobile-logout]")) {
    logoutMobile();
    return;
  }

  if (event.target.closest("[data-mobile-sign-in]")) {
    localStorage.removeItem(MOBILE_LOGGED_OUT_KEY);
    await renderMobile();
    return;
  }

  if (!event.target.closest(".mobile-menu-wrap")) {
    document.querySelector("[data-mobile-account-menu]")?.classList.remove("open");
  }

  const close = event.target.closest("[data-close-modal]");
  const card = event.target.closest("[data-modal-card]");
  if (close && !card) closeModal();
  if (event.target.matches("[data-close-modal]")) closeModal();

  const agentChoice = event.target.closest("[data-agent-choice]");
  if (agentChoice) {
    const agentName = agentChoice.dataset.agentChoice;
    const mode = agentChoice.dataset.agentMode;
    closeModal();
    if (mode === "prompt") await sendMobilePrompt(agentName);
    if (mode === "output") await sendMobileOutput(agentName);
  }

  const confirm = event.target.closest("[data-confirm-task]");
  if (confirm) {
    const action = confirm.dataset.confirmAction;
    const id = confirm.dataset.confirmTask;
    closeModal();
    if (action === "APPROVE") await respondHumanTask(id, "APPROVE", "");
    else await respondHumanTask(id, "RESPOND", "No. Please revise or wait for further instruction.");
  }

  const taskResponse = event.target.closest("[data-send-task-response]");
  if (taskResponse) {
    const text = document.getElementById("taskResponseText")?.value.trim() || "";
    if (!text) return;
    const id = taskResponse.dataset.sendTaskResponse;
    closeModal();
    await respondHumanTask(id, "RESPOND", text);
  }

  const preview = event.target.closest("[data-preview-src]");
  if (preview) showModal(previewDialog(preview.dataset.previewSrc, preview.dataset.previewTitle));

  document.addEventListener("click", handleMobileClick, { once: true });
}

async function sendMobilePrompt(agentName) {
  const text = document.getElementById("mobilePrompt")?.value.trim() || "";
  if (!text) {
    mobileState.status = "Write a prompt first.";
    await renderMobile();
    return;
  }

  mobileState.status = "Sending prompt to " + agentName + "...";
  document.getElementById("app").innerHTML = mobileShell();
  const result = await post("/api/sessions", { message: text, mode: "direct", agent: agentName });
  mobileState.currentSessionId = result.sessionId;
  localStorage.setItem("purpleLayersLastSessionId", result.sessionId);
  mobileState.status = "Prompt sent to " + agentName + ".";
  await renderMobile();
}

async function sendMobileOutput(agentName) {
  const raw = latestRawOutput();
  const message = raw && raw !== "No output yet." ? raw : (document.getElementById("mobilePrompt")?.value.trim() || "");
  if (!message) {
    mobileState.status = "No output or prompt available to send.";
    await renderMobile();
    return;
  }
  const result = await post("/api/sessions", { message, mode: "direct", agent: agentName });
  mobileState.currentSessionId = result.sessionId;
  localStorage.setItem("purpleLayersLastSessionId", result.sessionId);
  mobileState.status = "Output sent to " + agentName + ".";
  await renderMobile();
}

async function respondHumanTask(taskId, action, prompt) {
  mobileState.status = action === "APPROVE" ? "Approving task..." : "Sending human response...";
  await post(`/api/data-hub/human-tasks/${encodeURIComponent(taskId)}/respond`, { action, prompt });
  mobileState.activeHumanTaskId = "";
  mobileState.promptMode = "normal";
  mobileState.status = "Workflow resumed.";
  await renderMobile();
}

async function render() {
  await renderMobile();
  startPendingTasksAutoRefresh();
}

render().catch(error => {
  document.getElementById("app").innerHTML = `<main class="surface"><section class="card red"><h1>App failed to load</h1><p>${esc(error.message)}</p></section></main>`;
});
