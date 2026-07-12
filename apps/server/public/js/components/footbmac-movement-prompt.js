import { api } from '../core/api.js';

const ACTION_TYPE = 'FOOTBMAC_MOVEMENT_PROMPT';
let activeTaskId = '';
let pollTimer = null;
let dragState = null;
let selectedTeam = 'hometeam';
const dismissedTaskIds = new Set();

function ensureBox() {
  let box = document.getElementById('footbmacMovementPrompt');
  if (box) return box;
  box = document.createElement('div');
  box.id = 'footbmacMovementPrompt';
  box.className = 'footbmac-movement-prompt hidden';
  box.innerHTML = `
    <div class="footbmac-movement-title" data-footbmac-drag>
      <span id="footbmacMovementPromptTitle">FootbMac Movement</span>
      <button type="button" id="footbmacMovementPromptClose" title="Hide this prompt">X</button>
    </div>
    <div class="footbmac-movement-meta" id="footbmacMovementPromptMeta">Waiting for workflow...</div>
    <div class="footbmac-movement-team-toggle" role="group" aria-label="Team selector">
      <button type="button" data-footbmac-team="hometeam" class="active">Home Team</button>
      <button type="button" data-footbmac-team="awayteam">Away Team</button>
    </div>
    <textarea id="footbmacMovementPromptText" spellcheck="false" placeholder="Describe movement, or paste movement JSON"></textarea>
    <div class="footbmac-movement-actions">
      <button type="button" id="footbmacMovementPromptSend">Send</button>
      <span id="footbmacMovementPromptStatus"></span>
    </div>
  `;
  document.body.appendChild(box);
  bindBox(box);
  return box;
}

function bindBox(box) {
  box.querySelector('#footbmacMovementPromptClose')?.addEventListener('click', () => {
    if (activeTaskId) dismissedTaskIds.add(activeTaskId);
    box.classList.add('hidden');
  });
  box.querySelector('#footbmacMovementPromptSend')?.addEventListener('click', sendPrompt);
  box.querySelectorAll('[data-footbmac-team]').forEach(button => {
    button.addEventListener('click', () => {
      selectedTeam = button.dataset.footbmacTeam || 'hometeam';
      updateTeamToggle(box);
    });
  });
  box.querySelector('#footbmacMovementPromptText')?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.ctrlKey) {
      event.preventDefault();
      sendPrompt();
    }
  });
  box.querySelector('[data-footbmac-drag]')?.addEventListener('pointerdown', event => {
    if (event.target.closest('button')) return;
    const rect = box.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  });
  window.addEventListener('pointermove', event => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const nextLeft = Math.max(6, Math.min(window.innerWidth - 80, dragState.left + event.clientX - dragState.startX));
    const nextTop = Math.max(6, Math.min(window.innerHeight - 60, dragState.top + event.clientY - dragState.startY));
    box.style.left = nextLeft + 'px';
    box.style.top = nextTop + 'px';
    box.style.right = 'auto';
    box.style.bottom = 'auto';
  });
  window.addEventListener('pointerup', event => {
    if (dragState && event.pointerId === dragState.pointerId) dragState = null;
  });
}

function updateTeamToggle(box) {
  box.querySelectorAll('[data-footbmac-team]').forEach(button => {
    button.classList.toggle('active', button.dataset.footbmacTeam === selectedTeam);
  });
}

function looksLikeJson(text) {
  return /^\s*\{[\s\S]*\}\s*$/.test(text);
}

function promptWithSelectedTeam(text) {
  const clean = String(text || '').trim();
  if (!clean || looksLikeJson(clean)) return clean;
  if (/^(hometeam|awayteam)\b/i.test(clean)) return clean;
  return selectedTeam + ' ' + clean;
}

function latestMovementTask(tasks) {
  const waiting = (Array.isArray(tasks) ? tasks : [])
    .filter(task => task?.actionType === ACTION_TYPE && task?.status === 'WAITING_WORKFLOW')
    .filter(task => task?.id && !dismissedTaskIds.has(task.id));
  return waiting[0] || null;
}

async function pollMovementTasks() {
  try {
    const response = await api.humanTasks();
    const task = latestMovementTask(response?.humanTasks || response?.tasks || response || []);
    if (!task) return;
    openForTask(task);
  } catch {
    // This prompt is a convenience surface; workflow state is still logged server-side.
  }
}

function openForTask(task) {
  const box = ensureBox();
  const title = box.querySelector('#footbmacMovementPromptTitle');
  const meta = box.querySelector('#footbmacMovementPromptMeta');
  const status = box.querySelector('#footbmacMovementPromptStatus');
  const text = box.querySelector('#footbmacMovementPromptText');
  if (activeTaskId !== task.id) {
    activeTaskId = task.id;
    text.value = '';
    status.textContent = '';
  }
  updateTeamToggle(box);
  title.textContent = task.title || 'FootbMac Movement';
  meta.textContent = task.description || 'Describe movement, or paste movement JSON.';
  box.classList.remove('hidden');
}

async function sendPrompt() {
  const box = ensureBox();
  const text = box.querySelector('#footbmacMovementPromptText');
  const status = box.querySelector('#footbmacMovementPromptStatus');
  const send = box.querySelector('#footbmacMovementPromptSend');
  const prompt = String(text.value || '').trim();
  const finalPrompt = promptWithSelectedTeam(prompt);
  if (!activeTaskId) {
    status.textContent = 'No active task.';
    return;
  }
  if (!prompt) {
    status.textContent = 'Type a movement first.';
    return;
  }
  try {
    send.disabled = true;
    status.textContent = 'Sending...';
    await api.respondHumanTask(activeTaskId, { action: 'RESPOND', prompt: finalPrompt });
    status.textContent = 'Sent.';
    dismissedTaskIds.add(activeTaskId);
    activeTaskId = '';
    box.classList.add('hidden');
    text.value = '';
  } catch (error) {
    status.textContent = error?.message || 'Send failed.';
  } finally {
    send.disabled = false;
  }
}

export function initFootbmacMovementPrompt() {
  ensureBox();
  pollMovementTasks();
  if (!pollTimer) pollTimer = setInterval(pollMovementTasks, 2500);
}
