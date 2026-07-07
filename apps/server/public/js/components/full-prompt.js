import { $, esc } from "../core/dom.js";
import { getPromptConsoleState, loadSessionConsole, renderPromptOutputHtml, setPromptDraft } from "./prompt-console.js";

let activeCanvasId = null;

function ensureShell() {
  let shell = $("#fullPromptBackdrop");
  if (shell) return shell;
  document.body.insertAdjacentHTML("beforeend",
    '<div class="full-prompt-backdrop" id="fullPromptBackdrop">' +
      '<section class="full-prompt-shell bevel-out" role="dialog" aria-modal="true" aria-label="Prompt output dialog">' +
        '<div class="full-prompt-titlebar"><b id="fullPromptTitle">Prompt Output</b><button class="mini-btn" data-action="closeFullPrompt">Close</button></div>' +
        '<div class="full-prompt-chat bevel-in" data-role="output" data-canvas=""></div>' +
        '<div class="full-prompt-composer bevel-in">' +
          '<textarea class="prompt-textarea full-prompt-input" data-role="prompt" data-canvas="" placeholder="Write a workflow prompt or instruction package..."></textarea>' +
          '<div class="full-prompt-actions">' +
            '<button class="mini-btn" data-action="addPromptFiles" data-canvas="">Add Files</button>' +
            '<button class="mini-btn" data-action="addPromptFolder" data-canvas="">Add Folder</button>' +
            '<button class="mini-btn" data-action="openOutputFolder" data-canvas="">Open Folder</button>' +
            '<button class="mini-btn" data-action="sendWorkflowPrompt" data-canvas="">Send Prompt</button>' +
            '<button class="mini-btn" data-action="sendOutputToAgent" data-canvas="">Send Output To Agent</button>' +
            '<input class="hidden-file-input" data-role="fileInput" data-canvas="" type="file" multiple>' +
            '<input class="hidden-file-input" data-role="folderInput" data-canvas="" type="file" webkitdirectory multiple>' +
            '<div class="prompt-status full-prompt-status" data-role="status" data-canvas="">Ready.</div>' +
          '</div>' +
        '</div>' +
      '</section>' +
    '</div>');
  shell = $("#fullPromptBackdrop");
  shell?.addEventListener("input", event => {
    if (event.target?.matches?.('[data-role="prompt"]') && activeCanvasId) {
      setPromptDraft(activeCanvasId, event.target.value);
    }
  });
  return shell;
}

function bindCanvasId(shell, canvasId) {
  shell.querySelectorAll("[data-canvas]").forEach(el => {
    el.dataset.canvas = canvasId;
  });
}

export function openFullPrompt(source) {
  const canvasId = source?.dataset?.canvas || "workflowCanvas";
  openCanvasPrompt(canvasId);
}

function openCanvasPrompt(canvasId, titleText) {
  const shell = ensureShell();
  if (!shell) return;
  activeCanvasId = canvasId;
  bindCanvasId(shell, canvasId);
  const snapshot = getPromptConsoleState(canvasId);
  const title = $("#fullPromptTitle");
  if (title) title.textContent = titleText || (canvasId === "workflowCanvasLarge" ? "Workflow Prompt Output" : canvasId.startsWith("session-") ? "Session Prompt Output" : "Overview Prompt Output");
  const output = shell.querySelector('[data-role="output"]');
  if (output) output.innerHTML = renderPromptOutputHtml(snapshot.output || "No output yet.", canvasId);
  const prompt = shell.querySelector('[data-role="prompt"]');
  if (prompt) prompt.value = snapshot.prompt || "";
  const status = shell.querySelector('[data-role="status"]');
  if (status) status.textContent = snapshot.status || "Ready.";
  shell.classList.add("on");
  setTimeout(() => prompt?.focus({ preventScroll: true }), 30);
}

export async function openSessionPrompt(source) {
  const sessionId = source?.dataset?.sessionId || source;
  if (!sessionId) return;
  const shell = ensureShell();
  if (!shell) return;
  shell.classList.add("on");
  const title = $("#fullPromptTitle");
  if (title) title.textContent = "Loading Session " + String(sessionId).slice(0, 8);
  const output = shell.querySelector('[data-role="output"]');
  if (output) output.textContent = "Loading session transcript...";
  try {
    const loaded = await loadSessionConsole(sessionId);
    openCanvasPrompt(loaded.canvasId, "Session " + sessionId.slice(0, 8) + " Conversation");
  } catch (error) {
    if (title) title.textContent = "Session Load Failed";
    if (output) output.textContent = error.message || String(error);
  }
}

export function closeFullPrompt() {
  $("#fullPromptBackdrop")?.classList.remove("on");
}
