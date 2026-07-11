import { api } from "../core/api.js";
import { state } from "../core/state.js";
import { $, esc, colorFor, initials, prettyName } from "../core/dom.js";
import { refreshRuns } from "../views/runs.js";

const attachments = {};
const outputs = {};
const outputArtifacts = {};
const promptDrafts = {};
const promptStatuses = {};
const continuationSessions = {};
const lastSessions = {};
let pendingCanvasId = null;
let pendingPickerMode = 'output';

function rootFor(canvasId) { return document.getElementById(canvasId); }
function scopedSelector(canvasId, role) { return '[data-role="' + role + '"][data-canvas="' + CSS.escape(canvasId) + '"]'; }
function fields(canvasId, role) { return Array.from(document.querySelectorAll(scopedSelector(canvasId, role))); }
function field(canvasId, role) { return fields(canvasId, role)[0] || rootFor(canvasId)?.querySelector('[data-role="' + role + '"]'); }
function status(canvasId, message) { promptStatuses[canvasId] = message; for (const el of fields(canvasId, 'status')) el.textContent = message; }
function output(canvasId, text) { outputs[canvasId] = text || ''; for (const el of fields(canvasId, 'output')) el.innerHTML = el.classList.contains('full-prompt-chat') ? renderPromptOutputPanel(canvasId, text || 'No output yet.', false) : renderPromptOutputBlock(canvasId, text || 'No output yet.'); }
function attachmentSummary(canvasId) { const items = attachments[canvasId] || []; if (!items.length) return 'No files attached.'; return items.length + ' selected: ' + items.slice(0, 5).join(', ') + (items.length > 5 ? ' ...' : ''); }
function rememberPrompt(canvasId) { const active = document.activeElement?.matches?.(scopedSelector(canvasId, 'prompt')) ? document.activeElement : null; const el = active || field(canvasId, 'prompt'); if (el) promptDrafts[canvasId] = el.value; return promptDrafts[canvasId] || ''; }
function promptMessage(canvasId) { const text = rememberPrompt(canvasId).trim(); const refs = attachments[canvasId] || []; return text + (refs.length ? '\n\nAttached references:\n' + refs.map(name => '- ' + name).join('\n') : ''); }
function cleanMediaUrl(value) {
  return String(value || '')
    .trim()
    .replace(/^sandbox:/i, '')
    .replace(/[)\].,;]+$/g, '');
}
function decodedUrl(value) {
  try { return decodeURIComponent(cleanMediaUrl(value)); } catch { return cleanMediaUrl(value); }
}
function mediaType(value) {
  const url = decodedUrl(value).toLowerCase().split('#')[0];
  if (/^data:image\//i.test(value) || /\.(png|jpe?g|gif|webp|bmp|svg)(\?.*)?$/i.test(url)) return 'image';
  if (/^data:video\//i.test(value) || /\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/i.test(url)) return 'video';
  if (/^data:audio\//i.test(value) || /\.(mp3|wav|m4a|ogg|flac|aac)(\?.*)?$/i.test(url)) return 'audio';
  if (/\.pdf(\?.*)?$/i.test(url)) return 'pdf';
  if (/\.csv(\?.*)?$/i.test(url)) return 'csv';
  if (/\.(docx?|pptx?|xlsx?|md|txt|html|json|xml|ya?ml|js|jsx|ts|py|sql)(\?.*)?$/i.test(url)) return 'file';
  return '';
}
function isImageUrl(value) { return mediaType(value) === 'image'; }
function fileNameFromUrl(value) {
  const url = decodedUrl(value);
  const match = url.match(/[?&]path=([^&]+)/i);
  if (match) return decodedUrl(match[1]).split(/[\\/]/).pop() || 'artifact';
  return url.split(/[\\/]/).pop()?.split('?')[0] || url;
}
function sanitizeInlineSvg(value) {
  return String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/\s(href|src)\s*=\s*(['"])\s*javascript:[\s\S]*?\2/gi, '');
}
function renderMediaPreview(url, label = '') {
  const clean = cleanMediaUrl(url);
  const type = mediaType(clean);
  const title = label || fileNameFromUrl(clean);
  if (type === 'image') return '<figure class="prompt-output-image"><img src="' + esc(clean) + '" alt="' + esc(title || 'output image') + '"><figcaption>' + esc(title || clean) + '</figcaption></figure>';
  if (type === 'video') return '<figure class="prompt-output-media"><video controls src="' + esc(clean) + '"></video><figcaption>' + esc(title || clean) + '</figcaption></figure>';
  if (type === 'audio') return '<figure class="prompt-output-media"><audio controls src="' + esc(clean) + '"></audio><figcaption>' + esc(title || clean) + '</figcaption></figure>';
  const kind = type ? type.toUpperCase() : 'FILE';
  return '<a class="prompt-file-card" target="_blank" href="' + esc(clean) + '"><b>' + esc(kind) + '</b><span>' + esc(title || clean) + '</span></a>';
}
function renderCsvPreview(csvText) {
  const rows = String(csvText || '').trim().split(/\r?\n/).slice(0, 12).map(line => line.split(',').map(cell => cell.trim()));
  if (!rows.length) return '';
  const head = rows[0] || [];
  const body = rows.slice(1);
  return '<div class="prompt-table-preview"><table><thead><tr>' + head.map(cell => '<th>' + esc(cell) + '</th>').join('') + '</tr></thead><tbody>' + body.map(row => '<tr>' + head.map((_h, i) => '<td>' + esc(row[i] || '') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}
function renderPromptOutput(text) {
  const raw = String(text || '');
  const blocks = [];
  const token = html => {
    const key = '%%BOARDROOM_RENDER_' + blocks.length + '%%';
    blocks.push(html);
    return key;
  };
  let prepared = raw
    .replace(/```csv\s*([\s\S]*?)```/gi, (_match, csv) => token(renderCsvPreview(csv)))
    .replace(/<svg[\s\S]*?<\/svg>/gi, match => token('<figure class="prompt-output-image prompt-inline-svg">' + sanitizeInlineSvg(match) + '<figcaption>Inline SVG</figcaption></figure>'))
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt, url) => token(renderMediaPreview(url, alt)))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label, url) => {
      if (!mediaType(url) && !/^sandbox:/i.test(url) && !/^\/api\//i.test(url)) return _match;
      return token(renderMediaPreview(url, label));
    })
    .replace(/<(img|video|audio)\b[^>]*(?:src)\s*=\s*(['"])(.*?)\2[^>]*>(?:<\/\1>)?/gi, (_match, _tag, _quote, url) => token(renderMediaPreview(url)))
    .replace(/<a\b[^>]*href\s*=\s*(['"])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_match, _quote, url, label) => token(renderMediaPreview(url, label.replace(/<[^>]+>/g, '').trim())));
  let safe = esc(prepared).replace(/\b((?:sandbox:\/api\/|https?:\/\/|file:\/\/\/|\/api\/|\/)[^\s<>"']+)/gi, (_match, url) => {
    if (!mediaType(url) && !/^sandbox:\/api\//i.test(url) && !/^\/api\//i.test(url)) return esc(_match);
    return token(renderMediaPreview(url));
  });
  for (let i = 0; i < blocks.length; i++) safe = safe.replace('%%BOARDROOM_RENDER_' + i + '%%', blocks[i]);
  return safe || 'No output yet.';
}
function artifactLabel(file) {
  const name = file.name || file.fileName || file.relativePath || 'artifact';
  return name.replace(/\.(svg|png|jpe?g|webp|gif|pdf|csv|md|docx|xlsx|json|mmd|jsx)$/i, '');
}
function primaryArtifactFiles(canvasId) {
  const files = outputArtifacts[canvasId] || [];
  const seen = new Set();
  const preferred = files
    .filter(file => String(file?.relativePath || '').replace(/\\/g, '/').includes('outputs/artifacts/'))
    .filter(file => file.name !== 'manifest.json')
    .filter(file => file.type !== 'json');
  return preferred.filter(file => {
    const key = file.relativePath || file.path || file.name;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function artifactKindLabel(type) {
  if (type === 'image') return 'Preview';
  if (type === 'pdf') return 'PDF';
  if (type === 'csv') return 'CSV';
  if (type === 'markdown') return 'Markdown';
  if (type === 'docx') return 'Word';
  if (type === 'xlsx') return 'Excel';
  if (type === 'mermaid') return 'Mermaid';
  if (type === 'photoshop-script') return 'Photoshop';
  return type || 'File';
}
function renderArtifactShelf(canvasId) {
  const sessionId = sessionForCanvas(canvasId);
  const files = primaryArtifactFiles(canvasId);
  if (!sessionId || !files.length) return '';
  const previews = files
    .filter(file => file.type === 'image')
    .slice(0, 12)
    .map(file => {
      const url = api.sessionFileUrl(sessionId, file.path);
      return '<figure class="prompt-output-image artifact-preview-card"><img src="' + esc(url) + '" alt="' + esc(artifactLabel(file)) + '"><figcaption>' + esc(artifactLabel(file)) + '</figcaption></figure>';
    }).join('');
  const cards = files.map(file => {
    const url = api.sessionFileUrl(sessionId, file.path);
    return '<a class="artifact-link-card" target="_blank" href="' + esc(url) + '"><b>' + esc(artifactKindLabel(file.type)) + '</b><span>' + esc(file.name || file.relativePath || 'artifact') + '</span></a>';
  }).join('');
  return '<section class="prompt-artifact-shelf"><div class="prompt-artifact-heading">Artifacts / Previews</div>' + previews + '<div class="prompt-artifact-grid">' + cards + '</div></section>';
}
function renderPromptOutputPanel(canvasId, text, includeButtons) {
  return '<div class="prompt-output-content">' + renderPromptOutput(text) + '</div>' + renderArtifactShelf(canvasId) + (includeButtons ? '<div class="prompt-output-buttons"><button class="mini-btn" data-action="openFullPrompt" data-canvas="' + esc(canvasId) + '">Open Dialog</button><button class="mini-btn" data-action="openOutputFolder" data-canvas="' + esc(canvasId) + '">Open Folder</button></div>' : '');
}
function renderPromptOutputBlock(canvasId, text) {
  return renderPromptOutputPanel(canvasId, text, true);
}
function formatSessionTranscript(history) {
  const messages = history?.messages || [];
  if (!messages.length) return 'No messages found in this session yet.';
  const assistantMessages = messages.filter(message => message.role === 'assistant' && String(message.content || '').trim());
  const displayMessages = assistantMessages.length ? assistantMessages : messages.filter(message => String(message.content || '').trim());
  const rule = '----------------------------------------------------------------------------------------------------------------------';
  return displayMessages.map((message, index) => {
    const speaker = message.role === 'assistant'
      ? 'Node ' + String(index + 1) + ' - ' + (message.name || 'Assistant')
      : String(message.role || 'message').toUpperCase();
    return speaker + '\n' + rule + '\n' + (message.content || '').trim() + '\n' + rule;
  }).join('\n\n');
}

export function getPromptConsoleState(canvasId) { return { prompt: rememberPrompt(canvasId), output: outputs[canvasId] || '', status: promptStatuses[canvasId] || attachmentSummary(canvasId), attachments: attachments[canvasId] || [] }; }
export function setPromptDraft(canvasId, value) { promptDrafts[canvasId] = value || ''; for (const el of fields(canvasId, 'prompt')) el.value = promptDrafts[canvasId]; }
export function renderPromptOutputHtml(text, canvasId = '') { return canvasId ? renderPromptOutputPanel(canvasId, text, false) : renderPromptOutput(text); }
export async function loadSessionConsole(sessionId) {
  const canvasId = 'session-' + sessionId;
  continuationSessions[canvasId] = sessionId;
  lastSessions[canvasId] = sessionId;
  promptDrafts[canvasId] = promptDrafts[canvasId] || '';
  status(canvasId, 'Loading session ' + sessionId.slice(0, 8) + '...');
  const [sessionState, history, sessionOutputs] = await Promise.all([api.sessionStatus(sessionId), api.sessionHistory(sessionId), api.sessionOutputs(sessionId)]);
  outputArtifacts[canvasId] = sessionOutputs.outputs || [];
  outputs[canvasId] = formatSessionTranscript(history);
  promptStatuses[canvasId] = 'Session ' + sessionId.slice(0, 8) + (sessionState.running ? ' is running.' : ' loaded. Choose an agent to continue.');
  return { canvasId, sessionId, running: sessionState.running, output: outputs[canvasId], status: promptStatuses[canvasId], prompt: promptDrafts[canvasId] };
}
export function renderPromptBox(canvasId) { const draft = rememberPrompt(canvasId); const message = promptStatuses[canvasId] || attachmentSummary(canvasId); const lastOutput = outputs[canvasId] || 'No output yet.'; return '<div class="workflow-prompt bevel-in"><div class="workflow-section-title">Prompt Console</div><div class="workflow-prompt-grid"><textarea class="prompt-textarea" data-role="prompt" data-canvas="' + esc(canvasId) + '" placeholder="Write a workflow prompt or instruction package...">' + esc(draft) + '</textarea><div class="prompt-actions"><button class="mini-btn" data-action="addPromptFiles" data-canvas="' + esc(canvasId) + '">Add Files</button><button class="mini-btn" data-action="addPromptFolder" data-canvas="' + esc(canvasId) + '">Add Folder</button><button class="mini-btn" data-action="sendWorkflowPrompt" data-canvas="' + esc(canvasId) + '">Send Prompt</button><button class="mini-btn" data-action="sendOutputToAgent" data-canvas="' + esc(canvasId) + '">Send Output To Agent</button><input class="hidden-file-input" data-role="fileInput" data-canvas="' + esc(canvasId) + '" type="file" multiple><input class="hidden-file-input" data-role="folderInput" data-canvas="' + esc(canvasId) + '" type="file" webkitdirectory multiple><div class="prompt-status" data-role="status" data-canvas="' + esc(canvasId) + '">' + esc(message) + '</div></div><div class="prompt-output" data-role="output" data-canvas="' + esc(canvasId) + '">' + renderPromptOutputBlock(canvasId, lastOutput) + '</div></div></div>'; }
export function addPromptFiles(source) { const canvasId = source?.dataset.canvas || 'workflowCanvas'; field(canvasId, 'fileInput')?.click(); }
export function addPromptFolder(source) { const canvasId = source?.dataset.canvas || 'workflowCanvas'; field(canvasId, 'folderInput')?.click(); }
function sessionForCanvas(canvasId) {
  if (continuationSessions[canvasId]) return continuationSessions[canvasId];
  if (lastSessions[canvasId]) return lastSessions[canvasId];
  if (canvasId.startsWith('session-')) return canvasId.slice('session-'.length);
  return state.lastRuns?.[0]?.sessionId || '';
}
export async function openOutputFolder(source) { const canvasId = source?.dataset.canvas || 'workflowCanvas'; const sessionId = sessionForCanvas(canvasId); try { status(canvasId, sessionId ? 'Opening session log folder...' : 'Opening latest session log folder...'); const result = await api.openSessionFolder({ sessionId }); lastSessions[canvasId] = result.sessionId; status(canvasId, 'Opened logs: ' + result.folderPath); } catch (error) { status(canvasId, 'Open folder failed: ' + error.message); } }
export function handlePromptAttachmentInput(input) { const canvasId = input.dataset.canvas || 'workflowCanvas'; rememberPrompt(canvasId); attachments[canvasId] = Array.from(input.files || []).map(file => file.webkitRelativePath || file.name); status(canvasId, attachmentSummary(canvasId)); }
async function pollSessionOutput(sessionId, canvasId) { lastSessions[canvasId] = sessionId; for (let i = 0; i < 90; i++) { const state = await api.sessionStatus(sessionId); status(canvasId, 'Session ' + sessionId.slice(0, 8) + (state.running ? ' running...' : ' complete. Loading response...')); if (!state.running) break; await new Promise(resolve => setTimeout(resolve, 1000)); } const [history, sessionOutputs] = await Promise.all([api.sessionHistory(sessionId), api.sessionOutputs(sessionId)]); outputArtifacts[canvasId] = sessionOutputs.outputs || []; const assistantMessages = (history.messages || []).filter(message => message.role === 'assistant'); const text = assistantMessages.length ? assistantMessages[assistantMessages.length - 1].content : 'No assistant output returned yet.'; output(canvasId, text); status(canvasId, 'Response captured from session ' + sessionId.slice(0, 8) + '.'); refreshRuns(); return text; }
function pickerMessage(canvasId, mode) { return mode === 'prompt' ? promptMessage(canvasId) : (outputs[canvasId] || promptMessage(canvasId)); }
function pickerEmptyMessage(mode) { return mode === 'prompt' ? 'Type a prompt first.' : 'No prompt or output to send yet.'; }
function pickerTitle(mode) { return mode === 'prompt' ? 'Send Prompt To Agent' : 'Send Output To Agent'; }

export function sendWorkflowPrompt(source) { return openAgentPicker(source, 'prompt'); }
export function openAgentPicker(source, mode = 'output') { const canvasId = source?.dataset.canvas || 'workflowCanvas'; const text = pickerMessage(canvasId, mode); if (!text.trim()) return status(canvasId, pickerEmptyMessage(mode)); if (!state.agents.length) return status(canvasId, 'No agents loaded yet. Refresh agents first.'); pendingCanvasId = canvasId; pendingPickerMode = mode; const title = $('#agentPickerTitle'); if (title) title.textContent = pickerTitle(mode); const grid = $('#agentPickerGrid'); if (!grid) return; grid.innerHTML = state.agents.map(agent => '<button class="agent-choice" data-agent-name="' + esc(agent.name) + '"><span class="avatar bevel-in" style="background:' + colorFor(agent.name) + '">' + esc(initials(agent.name)) + '</span><span><b>' + esc(prettyName(agent.name)) + '</b><br><small>' + esc(agent.provider) + ' / ' + esc(agent.status) + '</small></span></button>').join(''); status(canvasId, 'Choose an agent for: ' + pickerTitle(mode) + '.'); $('#agentPickerBackdrop')?.classList.add('on'); }
export function closeAgentPicker() {
  const backdrop = $('#agentPickerBackdrop');
  if (backdrop) {
    backdrop.classList.remove('on');
    delete backdrop.dataset.pickerPurpose;
  }
  pendingCanvasId = null;
  pendingPickerMode = 'output';
}
export async function sendOutputToAgent(agentName) { const canvasId = pendingCanvasId || 'workflowCanvas'; const mode = pendingPickerMode; const message = pickerMessage(canvasId, mode); const sessionId = continuationSessions[canvasId]; closeAgentPicker(); if (!message.trim()) return status(canvasId, pickerEmptyMessage(mode)); try { status(canvasId, (sessionId ? 'Continuing session with ' : (mode === 'prompt' ? 'Sending prompt to ' : 'Sending output to ')) + agentName + '...'); const started = sessionId ? await api.continueSession(sessionId, { message, mode: 'direct', agent: agentName }) : await api.startSession({ message, mode: 'direct', agent: agentName }); await pollSessionOutput(started.sessionId, canvasId); if (sessionId) { const history = await api.sessionHistory(sessionId); output(canvasId, formatSessionTranscript(history)); status(canvasId, 'Session ' + sessionId.slice(0, 8) + ' continued.'); } } catch (error) { status(canvasId, (sessionId ? 'Session continue failed: ' : mode === 'prompt' ? 'Prompt send failed: ' : 'Agent handoff failed: ') + error.message); } }
