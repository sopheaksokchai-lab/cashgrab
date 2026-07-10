import { api } from "../core/api.js";
import { state } from "../core/state.js";
import { esc, setHTML } from "../core/dom.js";
export { renderHotkeys, resetHotkeys } from "../core/hotkeys.js";

const PROVIDERS = ["OPENAI", "ANTHROPIC", "GOOGLE", "MISTRAL", "LOCAL"];

function providerOptions(selected) {
  return PROVIDERS.map(provider => '<option value="' + provider + '"' + (provider === selected ? ' selected' : '') + '>' + provider + '</option>').join('');
}

function accountRow(account) {
  return '<tr><td>' + esc(account.label) + '</td><td>' + esc(account.provider) + '</td><td>' + esc(account.envKeyName) + '</td><td>' + esc(account.baseUrl || '-') + '</td><td>' + esc(account.rpmLimit ?? '-') + '</td><td>' + esc(account.totalTpmLimit ?? '-') + '</td><td>' + esc(account.maxConcurrent ?? '-') + '</td><td>' + (account.isEnabled ? '<span class="ok">ON</span>' : '<span class="bad">OFF</span>') + '</td><td><button class="mini-btn danger" data-action="deleteProviderAccount" data-account-id="' + esc(account.id) + '">Delete</button></td></tr>';
}

export async function refreshProviderAccounts() {
  const [accountsData, settingsData] = await Promise.all([api.providerAccounts(), api.settings()]);
  state.providerAccounts = accountsData.accounts || [];
  state.appSettings = settingsData.settings || {};
  renderProviderAccounts();
}

export function renderProviderAccounts() {
  const rows = state.providerAccounts.length ? state.providerAccounts.map(accountRow).join('') : '<tr><td colspan="9">No provider accounts configured. Defaults still read the normal .env keys.</td></tr>';
  const reportOutputDir = state.appSettings.reportOutputDir || state.appSettings.defaultReportOutputDir || '';
  const openAiMaxToolRounds = state.appSettings.openAiMaxToolRounds || state.appSettings.defaultOpenAiMaxToolRounds || 8;
  const html = '<div class="dashboard-grid">'
    + '<div class="info-box bevel-in wide"><h4>Options</h4>'
    + '<label>Final Report Output Folder<input class="editor-input" id="reportOutputDir" value="' + esc(reportOutputDir) + '" placeholder="' + esc(state.appSettings.defaultReportOutputDir || '') + '"></label>'
    + '<label>OpenAI Max Tool Rounds<input class="editor-input" id="openAiMaxToolRounds" type="number" min="1" max="50" step="1" value="' + esc(openAiMaxToolRounds) + '"></label>'
    + '<p>Completed workflow reports will be copied here as final-report.md, combined-output.csv, and metadata.json. Session logs stay in the logs folder.</p>'
    + '<button class="mini-btn" data-action="saveAppSettings">Save Options</button> <span id="appSettingsStatus" class="editor-status">Ready.</span>'
    + '</div>'
    + '<div class="info-box bevel-in wide"><h4>Provider Accounts</h4><div class="runsbox bevel-in"><table><thead><tr><th>Label</th><th>Provider</th><th>Env Key</th><th>Base URL</th><th>RPM</th><th>TPM</th><th>Concurrent</th><th>Enabled</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div></div>'
    + '<div class="info-box bevel-in"><h4>Add Provider Account</h4>'
    + '<label>Label<input class="editor-input" id="paLabel" placeholder="Gemini Video Account"></label>'
    + '<label>Provider<select class="editor-input" id="paProvider">' + providerOptions('OPENAI') + '</select></label>'
    + '<label>Env Key Name<input class="editor-input" id="paEnvKey" placeholder="OPENAI_API_KEY_MAIN"></label>'
    + '<label>Base URL<input class="editor-input" id="paBaseUrl" placeholder="none, or http://localhost:11434"></label>'
    + '<label>RPM<input class="editor-input" id="paRpm" type="number" min="0" placeholder="none"></label>'
    + '<label>Total TPM<input class="editor-input" id="paTpm" type="number" min="0" placeholder="none"></label>'
    + '<label>Max Concurrent<input class="editor-input" id="paConcurrent" type="number" min="1" value="1"></label>'
    + '<button class="mini-btn" data-action="createProviderAccount">Create Account</button> <span id="providerAccountStatus" class="editor-status">Ready.</span>'
    + '</div>'
    + '<div class="info-box bevel-in"><h4>Telegram Settings</h4><p>Use TELEGRAM_BOT_TOKEN and TELEGRAM_ALLOWED_CHAT_IDS in .env. Telegram send/receive routes are now available under /api/triggers/telegram.</p></div>'
    + '<div class="info-box bevel-in"><h4>Local / Ollama</h4><p>Set provider LOCAL and model llama3.2:3b or deepseek-r1:8b. Base URL defaults to http://localhost:11434.</p></div>'
    + '</div>';
  setHTML('providerAccountPanel', html);
}

function status(message, bad = false) {
  const el = document.getElementById('providerAccountStatus');
  if (el) { el.textContent = message; el.className = 'editor-status' + (bad ? ' bad' : ''); }
}

function settingsStatus(message, bad = false) {
  const el = document.getElementById('appSettingsStatus');
  if (el) { el.textContent = message; el.className = 'editor-status' + (bad ? ' bad' : ''); }
}

function value(id) { return document.getElementById(id)?.value || ''; }
function optionalInt(id) { const v = value(id); return v ? Number(v) : null; }

export async function saveAppSettings() {
  try {
    settingsStatus('Saving options...');
    const data = await api.saveSettings({
      reportOutputDir: value('reportOutputDir').trim(),
      openAiMaxToolRounds: optionalInt('openAiMaxToolRounds') || 8
    });
    state.appSettings = data.settings || {};
    renderProviderAccounts();
    settingsStatus('Saved.');
  } catch (error) {
    settingsStatus('Save failed: ' + error.message, true);
  }
}

export async function createProviderAccount() {
  try {
    status('Creating provider account...');
    await api.createProviderAccount({
      label: value('paLabel').trim(),
      provider: value('paProvider'),
      envKeyName: value('paEnvKey').trim() || (value('paProvider') === 'LOCAL' ? 'OLLAMA_BASE_URL' : ''),
      baseUrl: value('paBaseUrl').trim() || null,
      rpmLimit: optionalInt('paRpm'),
      totalTpmLimit: optionalInt('paTpm'),
      maxConcurrent: optionalInt('paConcurrent') || 1,
      isEnabled: true
    });
    await refreshProviderAccounts();
  } catch (error) {
    status('Create failed: ' + error.message, true);
  }
}

export async function deleteProviderAccount(source) {
  const id = source?.dataset?.accountId;
  if (!id || !confirm('Delete provider account?')) return;
  await api.deleteProviderAccount(id);
  await refreshProviderAccounts();
}
