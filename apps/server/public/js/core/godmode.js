import { api } from "./api.js";
import { $, setText } from "./dom.js";
import { state } from "./state.js";
import { refreshRuns } from "../views/runs.js";

const JSON_HEADERS = { 'Content-Type': 'application/json' };

export function adminHeaders() { return JSON_HEADERS; }
export function gmLog(message) { const consoleEl = $('#gmConsole'); if (!consoleEl) return; consoleEl.textContent += '\n> ' + (typeof message === 'string' ? message : JSON.stringify(message, null, 1)); consoleEl.scrollTop = consoleEl.scrollHeight; }
export function setGodMode(enabled) {
  state.godMode = Boolean(enabled);
  document.body.classList.toggle('godmode', state.godMode);
  $('#godmodeBtn')?.classList.toggle('on', state.godMode);
  setText('gmLabel', state.godMode ? 'GodMode: ON' : 'GodMode: OFF');
  setText('sysRole', 'Administrator');
  setText('titleText', state.godMode ? 'Agent Control Center - v1.0  [VISUAL OVERRIDE]' : 'Agent Control Center - v1.0');
}
export function enableFullControlMode() { setGodMode(true); }
export function disableFullControlMode() { setGodMode(false); }
export function toggleGodMode() { setGodMode(!state.godMode); }
export async function gmPeek() { const sessionId = $('#gmSession')?.value.trim(); if (!sessionId) return gmLog('enter a session id first.'); try { gmLog(await api.godPeek(sessionId)); } catch (error) { gmLog('peek failed: ' + error.message); } }
export async function gmKill() { const sessionId = $('#gmSession')?.value.trim(); if (!sessionId) return gmLog('enter a session id first.'); try { gmLog(await api.godKill(sessionId)); } catch (error) { gmLog('kill failed: ' + error.message); } }
export async function gmForceHop() { const sessionId = $('#gmSession')?.value.trim(); if (!sessionId) return gmLog('enter a session id first.'); let payload; try { payload = JSON.parse($('#gmPayload')?.value || '{}'); } catch { return gmLog('payload is not valid JSON.'); } try { gmLog(await api.godForceHop(sessionId, { fromAgentId: $('#gmFrom')?.value, toAgentId: $('#gmTo')?.value, transitionData: payload })); refreshRuns(); } catch (error) { gmLog('force hop failed: ' + error.message); } }
export async function gmDirect() { const msg = $('#gmDirectMsg')?.value.trim(); if (!msg) return gmLog('type an instruction first.'); const agent = $('#gmDirectAgent')?.value; try { const result = await api.startSession({ message: msg, mode: 'direct', agent }); $('#gmSession').value = result.sessionId; gmLog('direct line opened to ' + agent + ' - session ' + result.sessionId.slice(0, 8) + '. watch the runs table, then Peek.'); refreshRuns(); } catch (error) { gmLog('direct line failed: ' + error.message); } }
export function fillGodModeAgentSelects() { const opts = state.agents.map(agent => '<option value="' + agent.id + '">' + agent.name + '</option>').join(''); const nameOpts = state.agents.map(agent => '<option value="' + agent.name + '">' + agent.name + '</option>').join(''); if ($('#gmFrom')) $('#gmFrom').innerHTML = opts; if ($('#gmTo')) $('#gmTo').innerHTML = opts; if ($('#gmDirectAgent')) $('#gmDirectAgent').innerHTML = nameOpts; }
