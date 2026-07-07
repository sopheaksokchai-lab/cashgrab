const employeeList = document.getElementById("employeeList");
const employeeStatus = document.getElementById("employeeStatus");
const activeAvatar = document.getElementById("activeAvatar");
const activeName = document.getElementById("activeName");
const activeMeta = document.getElementById("activeMeta");
const chatLog = document.getElementById("chatLog");
const promptBox = document.getElementById("promptBox");
const sendBtn = document.getElementById("sendBtn");
const sendStatus = document.getElementById("sendStatus");
const addFilesBtn = document.getElementById("addFilesBtn");
const addFolderBtn = document.getElementById("addFolderBtn");
const fileInput = document.getElementById("fileInput");
const folderInput = document.getElementById("folderInput");
const attachmentBar = document.getElementById("attachmentBar");

let agents = [];
let selectedAgent = null;
let attachments = [];
let currentSessionId = null;

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function initials(name) {
  return String(name || "--").split(/[-_\s]+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join("") || "--";
}

function prettyName(name) {
  return String(name || "").replace(/[-_]+/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
}

function colorFor(name) {
  const colors = ["#f4d03f", "#5dade2", "#e59866", "#82e0aa", "#c39bd3", "#f1948a", "#76d7c4"];
  let sum = 0;
  for (const char of String(name || "")) sum += char.charCodeAt(0);
  return colors[sum % colors.length];
}

async function fetchJSON(url, opts = {}) {
  const response = await fetch(url, opts);
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(data?.error || response.statusText);
  return data;
}

function setStatus(text, bad = false) {
  sendStatus.textContent = text;
  sendStatus.style.color = bad ? "var(--red)" : "var(--muted)";
}

function attachmentText() {
  if (!attachments.length) return "";
  return "\n\nAttached references:\n" + attachments.map(item => "- " + item).join("\n");
}

function updateAttachmentBar() {
  attachmentBar.textContent = attachments.length
    ? attachments.length + " selected: " + attachments.slice(0, 6).join(", ") + (attachments.length > 6 ? " ..." : "")
    : "No files attached.";
}

function isImageUrl(value) {
  return /\.(png|jpe?g|gif|webp|bmp|svg)(\?.*)?$/i.test(value) || /^data:image\//i.test(value);
}

function renderContent(text) {
  const raw = String(text || "");
  const images = [];
  let html = esc(raw).replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (match, alt, url) => {
    if (!isImageUrl(url)) return esc(match);
    const token = "%%IMG_" + images.length + "%%";
    images.push('<img src="' + esc(url) + '" alt="' + esc(alt || "output image") + '">');
    return token;
  });
  html = html.replace(/\b((?:https?:\/\/|file:\/\/\/|\/)[^\s<>"')]+?\.(?:png|jpe?g|gif|webp|bmp|svg)(?:\?[^\s<>"')]+)?)/gi, (_match, url) => {
    const token = "%%IMG_" + images.length + "%%";
    images.push('<img src="' + esc(url) + '" alt="output image">');
    return token;
  });
  images.forEach((image, index) => {
    html = html.replace("%%IMG_" + index + "%%", image);
  });
  return html;
}

function addMessage(role, text, label) {
  if (chatLog.querySelector(".empty-state")) chatLog.innerHTML = "";
  const div = document.createElement("div");
  div.className = "message " + role;
  div.innerHTML = '<span class="label">' + esc(label || role) + '</span>' + renderContent(text);
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function renderEmployees() {
  employeeList.innerHTML = agents.map(agent => {
    const active = selectedAgent?.name === agent.name ? " active" : "";
    return '<button class="employee-card' + active + '" data-agent="' + esc(agent.name) + '">'
      + '<span class="avatar" style="background:' + colorFor(agent.name) + '">' + esc(initials(agent.name)) + '</span>'
      + '<span><b>' + esc(prettyName(agent.name)) + '</b><br><small>' + esc(agent.provider) + ' / ' + esc(agent.model || "-") + ' / ' + esc(agent.status || "IDLE") + '</small></span>'
      + '</button>';
  }).join("");
  employeeStatus.textContent = agents.length + " employees loaded.";
}

function selectAgent(name) {
  selectedAgent = agents.find(agent => agent.name === name) || null;
  currentSessionId = null;
  attachments = [];
  updateAttachmentBar();
  if (!selectedAgent) return;
  activeAvatar.textContent = initials(selectedAgent.name);
  activeAvatar.style.background = colorFor(selectedAgent.name);
  activeName.textContent = prettyName(selectedAgent.name);
  activeMeta.textContent = selectedAgent.provider + " / " + selectedAgent.model + " / " + (selectedAgent.status || "IDLE");
  chatLog.innerHTML = '<div class="empty-state">Direct chat with ' + esc(prettyName(selectedAgent.name)) + ' is ready.</div>';
  renderEmployees();
  promptBox.focus();
}

async function loadAgents() {
  try {
    employeeStatus.textContent = "Loading employees...";
    agents = await fetchJSON("/api/agents");
    renderEmployees();
    if (agents[0]) selectAgent(agents[0].name);
  } catch (error) {
    employeeStatus.textContent = "Cannot load employees: " + error.message;
    employeeStatus.style.color = "var(--red)";
  }
}

async function pollSession(sessionId) {
  for (let i = 0; i < 120; i++) {
    const status = await fetchJSON("/api/sessions/" + encodeURIComponent(sessionId) + "/status");
    setStatus(status.running ? "Employee is replying..." : "Loading reply...");
    if (!status.running) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const history = await fetchJSON("/api/sessions/" + encodeURIComponent(sessionId) + "/history");
  const assistantMessages = (history.messages || []).filter(message => message.role === "assistant");
  const last = assistantMessages[assistantMessages.length - 1];
  addMessage("assistant", last?.content || "No assistant output returned.", selectedAgent ? prettyName(selectedAgent.name) : "Assistant");
}

async function sendPrompt() {
  const text = promptBox.value.trim();
  if (!selectedAgent) return setStatus("Select an employee first.", true);
  if (!text) return setStatus("Type a prompt first.", true);
  const message = text + attachmentText();
  promptBox.value = "";
  addMessage("user", message, "You");
  setStatus("Sending to " + prettyName(selectedAgent.name) + "...");
  sendBtn.disabled = true;

  try {
    const started = currentSessionId
      ? await fetchJSON("/api/sessions/" + encodeURIComponent(currentSessionId) + "/message", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message, mode: "direct", agent: selectedAgent.name }),
        })
      : await fetchJSON("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message, mode: "direct", agent: selectedAgent.name }),
        });
    currentSessionId = started.sessionId;
    await pollSession(currentSessionId);
    setStatus("Ready.");
  } catch (error) {
    addMessage("assistant", "Send failed: " + error.message, "System");
    setStatus("Send failed.", true);
  } finally {
    sendBtn.disabled = false;
  }
}

employeeList.addEventListener("click", event => {
  const card = event.target.closest(".employee-card");
  if (card) selectAgent(card.dataset.agent);
});

addFilesBtn.addEventListener("click", () => fileInput.click());
addFolderBtn.addEventListener("click", () => folderInput.click());
sendBtn.addEventListener("click", sendPrompt);
promptBox.addEventListener("keydown", event => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) sendPrompt();
});

function handleFiles(input) {
  attachments = Array.from(input.files || []).map(file => file.webkitRelativePath || file.name);
  updateAttachmentBar();
}

fileInput.addEventListener("change", () => handleFiles(fileInput));
folderInput.addEventListener("change", () => handleFiles(folderInput));

loadAgents();
