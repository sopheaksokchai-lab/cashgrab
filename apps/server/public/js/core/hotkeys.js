import { state } from "./state.js";
import { $, esc } from "./dom.js";
import { ACTIONS, runAction } from "./actions.js";
import { cycleTab } from "./tabs.js";
export function loadHotkeys() {
  const defaults = Object.fromEntries(Object.entries(ACTIONS).filter(([, action]) => action.hotkey !== false).map(([key, action]) => [key, action.key]));
  try { return { ...defaults, ...JSON.parse(localStorage.getItem('boardroomHotkeys') || '{}') }; }
  catch { return defaults; }
}
export function saveHotkeys() { localStorage.setItem('boardroomHotkeys', JSON.stringify(state.hotkeys)); }
export function keyCombo(event) {
  const parts = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  let key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  if (key === ' ') key = 'Space';
  if (!["Control", "Alt", "Shift", "Meta"].includes(key)) parts.push(key);
  return parts.join('+');
}
export function actionForCombo(combo) { return Object.keys(state.hotkeys).find(id => state.hotkeys[id] && state.hotkeys[id].toUpperCase() === combo.toUpperCase()); }
export function renderHotkeys() {
  const grid = $('#hotkeyGrid');
  if (!grid) return;
  const groups = {};
  for (const [id, action] of Object.entries(ACTIONS)) if (action.hotkey !== false) (groups[action.group] ||= []).push([id, action]);
  grid.innerHTML = Object.entries(groups).map(([group, rows]) => '<div class="hotkey-section"><h3>' + esc(group) + '</h3>' + rows.map(([id, action]) => '<div class="hotkey-row"><div class="hotkey-name" title="' + esc(action.label) + '">' + esc(action.label) + '</div><input readonly class="hotkey-input" data-hotkey="' + esc(id) + '" value="' + esc(state.hotkeys[id] || '') + '"></div>').join('') + '</div>').join('');
}
export function resetHotkeys() { state.hotkeys = Object.fromEntries(Object.entries(ACTIONS).filter(([, action]) => action.hotkey !== false).map(([key, action]) => [key, action.key])); saveHotkeys(); renderHotkeys(); }
export function initHotkeys() {
  state.hotkeys = loadHotkeys();
  renderHotkeys();
  document.addEventListener('keydown', event => {
    if (state.capturingAction) {
      event.preventDefault();
      const combo = keyCombo(event);
      if (combo) { state.hotkeys[state.capturingAction] = combo; state.capturingAction = null; saveHotkeys(); renderHotkeys(); }
      return;
    }
    const tag = document.activeElement?.tagName;
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);
    if (!typing && event.key === 'Tab' && $('#hkCaptureTabs')?.checked !== false) { event.preventDefault(); cycleTab(event.shiftKey); return; }
    const combo = keyCombo(event);
    const actionId = actionForCombo(combo);
    if (actionId && (!typing || event.key.startsWith('F'))) { event.preventDefault(); runAction(actionId); }
  });
  document.addEventListener('focusin', event => { if (event.target.matches('.hotkey-input')) { state.capturingAction = event.target.dataset.hotkey; event.target.classList.add('capturing'); event.target.value = 'Press keys...'; } });
  document.addEventListener('focusout', event => { if (event.target.matches('.hotkey-input')) { event.target.classList.remove('capturing'); if (state.capturingAction === event.target.dataset.hotkey) state.capturingAction = null; renderHotkeys(); } });
}
