import { api } from "../core/api.js";
import { state } from "../core/state.js";
import { $, esc, prettyName, setHTML } from "../core/dom.js";
import { agentCards } from "../components/agent-card.js";

let protectedAgents = [];
let selectedAgentId = "";

const TOOL_CATALOG = [
  { id: 'web_search', label: 'Web Search', description: 'Search web/current information' },
  { id: 'footbmac_source_researcher', label: 'FootbMac Source Researcher', description: 'Search, read pages, use browser/OCR fallbacks, save full text files, and save structured research to FootbMacLab' },
  { id: 'footbmac_assets_collector_worker', label: 'FootbMac Assets Collector', description: 'Collect Lineup Viewer match assets' },
  { id: 'footbmac_animation_json_writer', label: 'FootbMac Animation JSON Writer', description: 'Write Animation JSON Maker output into the FootBMac working folder' },
  { id: 'footbmac_scene_prompt_feeder', label: 'FootbMac Scene Prompt Feeder', description: 'Split scene planner text into one JSON-maker prompt per scene' },
  { id: 'footbmac_scene_prompt_feeder_ball', label: 'FootbMac Scene Prompt Feeder Ball', description: 'Create ball-only prompts and merge returned ball movement into scene JSON' },
  { id: 'footbmac_scene_pair_splitter', label: 'FootbMac Scene Pair Splitter', description: 'Split scene/base-position JSON into matching layout and movement pairs' },
  { id: 'footbmac_mp4_batch_renderer', label: 'FootbMac MP4 Batch Renderer', description: 'Render layout/movement scene pairs directly into MP4 files' },
  { id: 'footbmac_source_query_planner', label: 'FootbMac Source Query Planner', description: 'Build bounded source-specific search queries before web_search' },
  { id: 'footbmac_source_page_reader', label: 'FootbMac Source Page Reader', description: 'Fetch, validate, and read text from one match page' },
  { id: 'footbmac_source_text_packet_reader', label: 'FootbMac Source Text Packet Reader', description: 'Read every pending saved source-text packet before final JSON' },
  { id: 'footbmac_source_packet_writer', label: 'FootbMac Source Packet Writer', description: 'Save accepted page reads and source audit CSV' },
  { id: 'folder_inventory_parser', label: 'Folder Inventory Parser', description: 'Scan folders/files and create a manifest for delegation planning' },
  { id: 'read_file_metadata', label: 'Read File Metadata', description: 'Read universal file dates plus Office metadata when available' },
  { id: 'read_docx_text', label: 'Read Word Text', description: 'Read indexed DOCX paragraphs before editing' },
  { id: 'read_docx_metadata', label: 'Read Word Metadata', description: 'Read DOCX creation date and document metadata' },
  { id: 'edit_docx_paragraphs', label: 'Edit Word Paragraphs', description: 'Edit indexed DOCX paragraphs and save in place' },
  { id: 'verify_docx_changed', label: 'Verify Word Changed', description: 'Verify DOCX bytes/text changed against backup' },
  { id: 'read_xlsx_text', label: 'Read Excel Text', description: 'Read indexed XLSX text items before editing' },
  { id: 'edit_xlsx_text', label: 'Edit Excel Text', description: 'Edit indexed XLSX text items and save in place' },
  { id: 'verify_xlsx_changed', label: 'Verify Excel Changed', description: 'Verify XLSX bytes/text changed against backup' },
  { id: 'read_pptx_text', label: 'Read PowerPoint Text', description: 'Read indexed PPTX slide text before editing' },
  { id: 'edit_pptx_text', label: 'Edit PowerPoint Text', description: 'Edit indexed PPTX slide text and save in place' },
  { id: 'verify_pptx_changed', label: 'Verify PowerPoint Changed', description: 'Verify PPTX bytes/text changed against backup' },
  { id: 'read_plain_file', label: 'Read Plain File', description: 'Read TXT, Markdown, JSON, CSV, HTML, XML, and RTF files' },
  { id: 'write_plain_file', label: 'Write Plain File', description: 'Create or overwrite TXT, Markdown, JSON, CSV, HTML, XML, and RTF files' },
  { id: 'edit_plain_file', label: 'Edit Plain File', description: 'Edit TXT, Markdown, JSON, CSV, HTML, XML, and RTF files' },
  { id: 'verify_plain_file_changed', label: 'Verify Plain File Changed', description: 'Verify plain file bytes changed against backup' },
  { id: 'edit_docx_file', label: 'Edit Word File', description: 'Edit existing DOCX copies with safe replacements' },
  { id: 'edit_xlsx_file', label: 'Edit Excel File', description: 'Edit existing XLSX copies with safe replacements and sheet renames' },
  { id: 'edit_pptx_file', label: 'Edit PowerPoint File', description: 'Edit existing PPTX copies with safe replacements' },
  { id: 'create_chart_artifact', label: 'Create Chart', description: 'Render chart SVG/JSON artifacts' },
  { id: 'create_diagram_artifact', label: 'Create Diagram', description: 'Render Mermaid/diagram artifacts' },
  { id: 'create_table_artifact', label: 'Create Table', description: 'Create CSV and JSON table artifacts' },
  { id: 'create_map_artifact', label: 'Create Map', description: 'Create geographic map spec artifacts' },
  { id: 'create_image_artifact', label: 'Create Image', description: 'Create image request and SVG preview artifacts' },
  { id: 'create_photoshop_artifact', label: 'Create Photoshop Package', description: 'Create layered design JSON and Photoshop JSX package' },
  { id: 'create_pdf_report', label: 'Create PDF Report', description: 'Create multi-page PDF and Markdown report artifacts' },
  { id: 'create_docx_report', label: 'Create Word Report', description: 'Create editable DOCX report artifacts' },
  { id: 'create_xlsx_workbook', label: 'Create Excel Workbook', description: 'Create spreadsheet-ready workbook artifacts' },
  { id: 'create_pptx_deck', label: 'Create Slide Deck', description: 'Create presentation deck spec artifacts' },
  { id: 'create_audio_artifact', label: 'Create Audio', description: 'Create audio production spec artifacts' },
  { id: 'create_video_artifact', label: 'Create Video', description: 'Create video production spec artifacts' },
  { id: 'create_market_visual_pack', label: 'Create Market Visual Pack', description: 'Create bundled business-report visual specs' }
];
const TOOL_PACKS = [
  {
    id: 'web_search',
    label: 'Web Search',
    description: 'Native provider web search for discovery.',
    toolIds: ['web_search'],
    children: []
  },
  {
    id: 'footbmac_source_researcher',
    label: 'FootbMac Source Researcher',
    description: 'One clean source-research pack that exposes search, page reading, browser/OCR fallbacks, saved text files, SQL rows, JSON, audit, and mandatory packet reading.',
    toolIds: ['footbmac_source_researcher', 'footbmac_source_text_packet_reader'],
    children: ['footbmac_source_query_planner', 'footbmac_source_page_reader', 'footbmac_source_text_packet_reader', 'footbmac_source_packet_writer']
  },
  {
    id: 'footbmac_assets_collector_worker',
    label: 'FootbMac Asset Collector',
    description: 'Collect Lineup Viewer assets for a fixture.',
    toolIds: ['footbmac_assets_collector_worker'],
    children: []
  },
  {
    id: 'footbmac_animation_pipeline',
    label: 'FootbMac Animation Pipeline',
    description: 'Animation, scene splitting, ball movement, AfterFX, and MP4 render tools.',
    toolIds: [
      'footbmac_animation_json_writer',
      'footbmac_scene_prompt_feeder',
      'footbmac_scene_prompt_feeder_ball',
      'footbmac_scene_pair_splitter',
      'footbmac_afterfx_import_worker',
      'footbmac_afterfx_movement_applier',
      'footbmac_mp4_batch_renderer'
    ],
    children: [
      'footbmac_animation_json_writer',
      'footbmac_scene_prompt_feeder',
      'footbmac_scene_prompt_feeder_ball',
      'footbmac_scene_pair_splitter',
      'footbmac_afterfx_import_worker',
      'footbmac_afterfx_movement_applier',
      'footbmac_mp4_batch_renderer'
    ]
  },
  {
    id: 'file_migration_pipeline',
    label: 'File Migration Pipeline',
    description: 'Backup, list, intake, and feed uploaded files through worker queues.',
    toolIds: ['file_migration_intake_worker', 'file_backup_worker', 'file_list_generator_worker', 'file_feeder_worker'],
    children: ['file_migration_intake_worker', 'file_backup_worker', 'file_list_generator_worker', 'file_feeder_worker']
  },
  {
    id: 'office_file_editor',
    label: 'Office File Editor',
    description: 'Read, edit, and verify Word, Excel, PowerPoint, and plain files.',
    toolIds: [
      'read_file_metadata',
      'read_docx_metadata',
      'read_docx_text',
      'edit_docx_paragraphs',
      'edit_docx_file',
      'verify_docx_changed',
      'read_xlsx_text',
      'edit_xlsx_text',
      'edit_xlsx_file',
      'verify_xlsx_changed',
      'read_pptx_text',
      'edit_pptx_text',
      'edit_pptx_file',
      'verify_pptx_changed',
      'read_plain_file',
      'write_plain_file',
      'edit_plain_file',
      'verify_plain_file_changed'
    ],
    children: [
      'read_file_metadata',
      'read_docx_metadata',
      'read_docx_text',
      'edit_docx_paragraphs',
      'edit_docx_file',
      'verify_docx_changed',
      'read_xlsx_text',
      'edit_xlsx_text',
      'edit_xlsx_file',
      'verify_xlsx_changed',
      'read_pptx_text',
      'edit_pptx_text',
      'edit_pptx_file',
      'verify_pptx_changed',
      'read_plain_file',
      'write_plain_file',
      'edit_plain_file',
      'verify_plain_file_changed'
    ]
  },
  {
    id: 'folder_inventory_parser',
    label: 'Folder Inventory',
    description: 'Scan folders and create a compact manifest for delegation.',
    toolIds: ['folder_inventory_parser'],
    children: []
  },
  {
    id: 'artifact_creator',
    label: 'Artifact Creator',
    description: 'Create chart, diagram, table, map, image, report, deck, workbook, audio, video, and market pack artifacts.',
    toolIds: [
      'create_chart_artifact',
      'create_diagram_artifact',
      'create_table_artifact',
      'create_map_artifact',
      'create_image_artifact',
      'create_photoshop_artifact',
      'create_pdf_report',
      'create_docx_report',
      'create_xlsx_workbook',
      'create_pptx_deck',
      'create_audio_artifact',
      'create_video_artifact',
      'create_market_visual_pack'
    ],
    children: [
      'create_chart_artifact',
      'create_diagram_artifact',
      'create_table_artifact',
      'create_map_artifact',
      'create_image_artifact',
      'create_photoshop_artifact',
      'create_pdf_report',
      'create_docx_report',
      'create_xlsx_workbook',
      'create_pptx_deck',
      'create_audio_artifact',
      'create_video_artifact',
      'create_market_visual_pack'
    ]
  }
];
const HIDDEN_TOOL_IDS = new Set(['workspace_read', 'file_writer']);

const MODEL_CATALOG = {
  OPENAI: [
    'gpt-5.5',
    'gpt-5.5-2026-04-23',
    'gpt-5.4',
    'gpt-5.4-mini',
    'gpt-5.4-nano',
    'gpt-4.1',
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'gpt-4o',
    'gpt-4o-mini',
    'o4-mini',
    'o3',
    'o3-mini',
    'o1',
    'o1-mini',
    'o1-pro'
  ],
  ANTHROPIC: [
    'claude-fable-5',
    'claude-opus-4-8',
    'claude-sonnet-5',
    'claude-haiku-4-5-20251001',
    'claude-haiku-4-5'
  ],
  GOOGLE: [
    'gemini-3.5-flash',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite',
    'gemini-3-flash-preview',
    'gemini-2.5-pro',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-flash-latest',
    'gemini-flash-lite-latest'
  ],
  MISTRAL: [
    'mistral-medium-3-5', 'mistral-small-2603', 'mistral-large-2512',
    'ministral-14b-2512', 'ministral-8b-2512', 'ministral-3b-2512',
    'codestral-2508', 'devstral-2512', 'mistral-ocr-2603'
  ],
  LOCAL: [
    'llama3.2:3b',
    'llama3.2:1b',
    'llama3.1:8b',
    'llama3.1:70b',
    'llama3.1:405b',
    'deepseek-r1:1.5b',
    'deepseek-r1:7b',
    'deepseek-r1:8b',
    'deepseek-r1:14b',
    'deepseek-r1:32b',
    'deepseek-r1:70b',
    'deepseek-r1:671b',
    'deepseek-v3.1:671b'
  ]
};

const SERVICE_TIERS = ['', 'auto', 'default', 'flex', 'scale', 'priority'];
const REASONING_EFFORTS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const CONTEXT_MODES = [
  { value: '', label: 'default / full session history' },
  { value: 'FULL_SESSION', label: 'full session history' },
  { value: 'RECENT_MESSAGES', label: 'recent history with caps below' },
  { value: 'TASK_ONLY', label: 'task payload only' }
];
const BOOLEAN_CHOICES = ['', 'true', 'false'];
const AUDIO_VOICES = ['', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];
const AUDIO_FORMATS = ['', 'wav', 'mp3', 'flac', 'opus', 'pcm16'];

function agentSource() { return protectedAgents.length ? protectedAgents : state.agents; }
function selectedAgent() { return agentSource().find(agent => String(agent.id) === String(selectedAgentId)) || agentSource()[0]; }
function parseTools(value) { return String(value || '').split(',').map(item => item.trim()).filter(Boolean); }
function setAgentStatus(message, bad = false) { const el = $('#agentEditorStatus'); if (el) { el.textContent = message; el.className = 'editor-status' + (bad ? ' bad' : ''); } }
function selectedTools() {
  const selected = new Set();
  document.querySelectorAll('.tool-check:checked').forEach(input => {
    const ids = parseTools(input.dataset.toolIds || input.value);
    ids.forEach(id => selected.add(id));
  });
  return Array.from(selected);
}
function optionalNumber(id) { const value = $('#' + id)?.value; return value === undefined || value === '' ? undefined : Number(value); }
function selectedArray(id) { const value = $('#' + id)?.value || ''; return value ? value.split(',').map(item => item.trim()).filter(Boolean) : undefined; }
function jsonText(value) { return value === undefined || value === null || value === '' ? '' : JSON.stringify(value, null, 2); }
function parseJsonBox(id, label) {
  const value = $('#' + id)?.value.trim() || '';
  if (!value) return undefined;
  try { return JSON.parse(value); }
  catch { throw new Error(label + ' must be valid JSON.'); }
}
function setValue(id, value) { const el = $('#' + id); if (el) el.value = value ?? ''; }
function setChecked(id, value) { const el = $('#' + id); if (el) el.checked = Boolean(value); }
function isReasoningModel(model) { return /^(o1|o3|o4)(-|$)/i.test(String(model || '').trim()) || /^gpt-5(\.|-|$)/i.test(String(model || '').trim()); }

function renderSelectOptions(items, selected) {
  return items.map(item => '<option value="' + esc(item) + '"' + (item === (selected || '') ? ' selected' : '') + '>' + esc(item || 'none') + '</option>').join('');
}
function renderValueLabelOptions(items, selected) {
  return items.map(item => '<option value="' + esc(item.value) + '"' + (item.value === (selected || '') ? ' selected' : '') + '>' + esc(item.label) + '</option>').join('');
}
function backendToolCatalog() {
  const backendTools = (state.tools || []).map(tool => ({
    id: String(tool.id || ''),
    label: tool.label || prettyName(tool.id || ''),
    description: tool.description || 'Backend Boardroom tool'
  })).filter(tool => tool.id);
  const catalog = [{ id: 'web_search', label: 'Web Search', description: 'Native provider web search for discovery' }];
  const source = backendTools.length ? backendTools : TOOL_CATALOG.filter(tool => tool.id !== 'web_search');
  const seen = new Set(catalog.map(tool => tool.id));
  for (const tool of source) {
    if (!seen.has(tool.id)) {
      catalog.push(tool);
      seen.add(tool.id);
    }
  }
  return catalog;
}
function toolById(id, catalog = backendToolCatalog()) {
  return catalog.find(tool => tool.id === id) || TOOL_CATALOG.find(tool => tool.id === id) || { id, label: prettyName(id), description: '' };
}
function toolPackCatalog() {
  const backendIds = new Set(backendToolCatalog().map(tool => tool.id));
  return TOOL_PACKS.map(pack => ({
    ...pack,
    toolIds: pack.toolIds.filter(id => id === 'web_search' || backendIds.has(id)),
    children: (pack.children || []).filter(id => backendIds.has(id))
  })).filter(pack => pack.toolIds.length);
}
function packChecked(pack, selected) {
  return pack.toolIds.length > 0 && pack.toolIds.every(id => selected.has(id));
}
function renderToolOption(tool, selected, options = {}) {
  const ids = options.toolIds || [tool.id];
  const checked = options.checked === undefined ? selected.has(tool.id) : options.checked;
  const childLabel = options.children?.length
    ? 'Maps internally to: ' + options.children.map(id => toolById(id).label || id).join(', ')
    : '';
  const description = [tool.description, childLabel].filter(Boolean).join(' ');
  return '<label class="tool-option' + (options.className ? ' ' + esc(options.className) : '') + '"><input type="checkbox" class="tool-check" value="' + esc(tool.id) + '" data-tool-ids="' + esc(ids.join(',')) + '"' + (checked ? ' checked' : '') + '><span><b>' + esc(tool.label) + '</b><small>' + esc(description) + '</small></span></label>';
}
function renderToolPicker(tools = []) {
  const visibleTools = tools.filter(tool => !HIDDEN_TOOL_IDS.has(tool));
  const selected = new Set(visibleTools);
  const catalog = backendToolCatalog();
  const packs = toolPackCatalog();
  const knownToolIds = new Set(catalog.map(tool => tool.id));
  const custom = visibleTools.filter(tool => !knownToolIds.has(tool));
  const chips = visibleTools.length ? visibleTools.map(tool => '<span class="tool-chip" data-tool="' + esc(tool) + '">' + esc(tool) + '</span>').join('') : '<span class="tool-empty">No tools selected</span>';
  const packRows = packs.map(pack => renderToolOption(pack, selected, {
    checked: packChecked(pack, selected),
    toolIds: pack.toolIds,
    children: pack.children,
    className: 'tool-pack'
  })).join('');
  const advancedRows = catalog
    .filter(tool => tool.id !== 'web_search')
    .map(tool => renderToolOption(tool, selected, { className: 'advanced' }))
    .join('');
  return '<div class="tool-picker" id="agentToolPicker"><div class="tool-chip-row" id="toolChipRow">' + chips + '</div><div class="tool-option-grid">' + packRows + '</div><details class="tool-advanced"><summary>Advanced individual tools</summary><div class="tool-option-grid">' + advancedRows + '</div></details><div class="custom-tool-row"><input class="editor-input" id="customToolInput" placeholder="custom_tool_id" value="' + esc(custom.join(', ')) + '"><button type="button" class="mini-btn" data-action="addCustomTool">Add</button></div></div>';
}
function renderModelOptions(provider, selectedModel) {
  const catalog = { ...MODEL_CATALOG };
  if ((state.localModels || []).length) {
    const installed = state.localModels.map(model => model.name).filter(Boolean);
    catalog.LOCAL = Array.from(new Set([...installed, ...MODEL_CATALOG.LOCAL]));
  }
  const groups = Object.entries(catalog).map(([group, models]) => '<optgroup label="' + esc(group + (group === provider ? ' - current provider' : '') + (group === 'LOCAL' && (state.localModels || []).length ? ' / installed first' : '')) + '">' + models.map(model => '<option value="' + esc(model) + '"' + (model === selectedModel ? ' selected' : '') + '>' + esc(model) + '</option>').join('') + '</optgroup>').join('');
  const all = Object.values(catalog).flat();
  const custom = selectedModel && !all.includes(selectedModel) ? '<option value="' + esc(selectedModel) + '" selected>' + esc(selectedModel) + ' (custom/current)</option>' : '';
  return custom + groups;
}
function renderProviderAccountOptions(provider, selectedId) {
  const accounts = (state.providerAccounts || []).filter(account => !provider || account.provider === provider);
  const options = ['<option value="">None - use normal env</option>'].concat(accounts.map(account => '<option value="' + esc(account.id) + '"' + (String(account.id) === String(selectedId || '') ? ' selected' : '') + '>' + esc(account.label + ' / ' + account.envKeyName) + '</option>'));
  return options.join('');
}
function responsePreset(agent) {
  const type = agent?.responseFormat?.type || '';
  if (type === 'text' || type === 'json_object' || type === 'json_schema') return type;
  return agent?.responseFormat ? 'custom' : '';
}
function toolChoicePreset(agent) {
  const choice = agent?.toolChoice;
  if (!choice) return '';
  if (typeof choice === 'string') return choice;
  return choice.mode || '';
}
function refreshToolChips() { const row = $('#toolChipRow'); if (!row) return; const tools = selectedTools(); row.innerHTML = tools.length ? tools.map(tool => '<span class="tool-chip" data-tool="' + esc(tool) + '">' + esc(tool) + '</span>').join('') : '<span class="tool-empty">No tools selected</span>'; }
function hasConfiguredValue(value) { return value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0) && value !== false; }
function addOptional(payload, key, value, clearValue = null) {
  const current = selectedAgent()?.[key];
  if (hasConfiguredValue(value)) payload[key] = value;
  else if (hasConfiguredValue(current)) payload[key] = clearValue;
}
function boolFromSelect(id) { const value = $('#' + id)?.value || ''; return value === '' ? undefined : value === 'true'; }
function boolSelectValue(value) { return value === true ? 'true' : ''; }
function markNoneControls() {
  document.querySelectorAll('.optional-param').forEach(el => {
    const empty = el.type === 'checkbox' ? !el.checked : !el.value;
    el.classList.toggle('is-none', empty);
  });
}

function syncAgentParamHints() {
  const model = $('#agentModel')?.value || '';
  const note = $('#agentParamHint');
  if (!note) return;
  note.textContent = isReasoningModel(model)
    ? 'Reasoning model detected: runtime sends max_completion_tokens and reasoning_effort, and does not send top_p.'
    : 'Standard model: runtime uses max_tokens unless max_completion_tokens is explicitly set.';
}

export function addCustomTool() {
  const input = $('#customToolInput');
  if (!input) return;
  const values = parseTools(input.value);
  const picker = $('#agentToolPicker .tool-option-grid');
  for (const value of values) {
    if (!value || document.querySelector('.tool-check[value="' + CSS.escape(value) + '"]')) continue;
    picker?.insertAdjacentHTML('beforeend', '<label class="tool-option custom"><input type="checkbox" class="tool-check" value="' + esc(value) + '" checked><span><b>' + esc(value) + '</b><small>Custom tool id</small></span></label>');
  }
  input.value = '';
  refreshToolChips();
}
export function syncModelCatalog() {
  const provider = $('#agentProvider')?.value || 'OPENAI';
  const model = $('#agentModel')?.value || '';
  const select = $('#agentModel');
  if (select) select.innerHTML = renderModelOptions(provider, model);
  const accountSelect = $('#agentProviderAccount');
  if (accountSelect) accountSelect.innerHTML = renderProviderAccountOptions(provider, accountSelect.value);
  syncAgentParamHints();
  markNoneControls();
}
export function syncToolPicker() { refreshToolChips(); }
export function syncAgentOptionalDisplays() { markNoneControls(); }

export function renderAgentCards(targetId) {
  const options = targetId === 'agentCards' ? { limit: 6 } : {};
  setHTML(targetId, agentCards(state.agents, options));
}

function agentByName(name) { return agentSource().find(agent => agent.name === name) || state.agents.find(agent => agent.name === name); }
function publicAgentByName(name) { return state.agents.find(agent => agent.name === name); }
async function ensureFullAgent(agentName) {
  let agent = agentByName(agentName);
  if (agent?.systemPrompt !== undefined) return agent;
  const data = await api.adminAgents();
  protectedAgents = data.agents || data || [];
  return agentByName(agentName) || agent;
}
export async function openAgentDetails(source) {
  const agentName = source?.dataset?.agent;
  if (!agentName) return;
  const modal = $('#agentDetailBackdrop');
  const body = $('#agentDetailBody');
  const title = $('#agentDetailTitle');
  if (!modal || !body || !title) return;
  const publicAgent = publicAgentByName(agentName);
  title.textContent = prettyName(agentName);
  body.innerHTML = '<div class="editor-status">Loading agent details...</div>';
  modal.classList.add('on');
  try {
    const agent = await ensureFullAgent(agentName);
    const prompt = agent?.systemPrompt !== undefined ? agent.systemPrompt : 'System prompt is not loaded yet. Use Load Full Records.';
    body.innerHTML = '<div class="agent-detail-meta bevel-in"><b>Model</b><span>' + esc(agent?.model || publicAgent?.model || '-') + '</span><b>Provider</b><span>' + esc(agent?.provider || publicAgent?.provider || '-') + '</span></div><div class="agent-detail-prompt bevel-in"><h4>System Prompt</h4><pre>' + esc(prompt || '(empty system prompt)') + '</pre></div>';
  } catch (error) {
    const agent = publicAgent;
    body.innerHTML = '<div class="agent-detail-meta bevel-in"><b>Model</b><span>' + esc(agent?.model || '-') + '</span><b>Provider</b><span>' + esc(agent?.provider || '-') + '</span></div><div class="agent-detail-prompt bevel-in"><h4>System Prompt</h4><pre>Unable to load full prompt: ' + esc(error.message) + '</pre></div>';
  }
}
export function closeAgentDetails() { $('#agentDetailBackdrop')?.classList.remove('on'); }

export function renderAgentDetailPanel() {
  const agents = agentSource();
  if (!selectedAgentId && agents[0]) selectedAgentId = agents[0].id;
  const options = '<option value="">New agent draft</option>' + agents.map(agent => '<option value="' + esc(agent.id) + '"' + (String(agent.id) === String(selectedAgentId) ? ' selected' : '') + '>' + esc(prettyName(agent.name)) + '</option>').join('');
  setHTML('agentDetailPanel', '<div class="editor-grid"><div class="editor-list bevel-in"><select class="editor-select" id="agentEditorSelect">' + options + '</select><button class="mini-btn" data-action="newAgentDraft">New Agent Draft</button><button class="mini-btn" data-action="loadAgentRecords">Load Full Records</button></div><div class="editor-form bevel-in">' +
    '<label>Name<input class="editor-input" id="agentName"></label>' +
    '<label>Provider<select class="editor-input" id="agentProvider"><option>OPENAI</option><option>ANTHROPIC</option><option>GOOGLE</option><option>MISTRAL</option><option>LOCAL</option></select></label>' +
    '<label>Provider Account<select class="editor-input" id="agentProviderAccount"></select></label>' +
    '<label>Organization Path<input class="editor-input optional-param" id="agentOrganizationPath" placeholder="none, or HHH Holdings / Tan Pte Ltd / Sales"></label>' +
    '<label>Model<select class="editor-input" id="agentModel"></select></label>' +
    '<label>Temperature<input class="editor-input" id="agentTemperature" type="number" step="0.1" min="0" max="2"></label>' +
    '<label>Max Tokens<input class="editor-input optional-param" id="agentMaxTokens" type="number" min="1" placeholder="none"></label>' +
    '<label>Max Completion Tokens<input class="editor-input optional-param" id="agentMaxCompletionTokens" type="number" min="1" placeholder="none"></label>' +
    '<label>Top P<input class="editor-input optional-param" id="agentTopP" type="number" step="0.01" min="0" max="1" placeholder="none"></label>' +
    '<label>Frequency Penalty<input class="editor-input optional-param" id="agentFrequencyPenalty" type="number" step="0.1" min="-2" max="2" placeholder="none"></label>' +
    '<label>Presence Penalty<input class="editor-input optional-param" id="agentPresencePenalty" type="number" step="0.1" min="-2" max="2" placeholder="none"></label>' +
    '<label>Reasoning Effort<select class="editor-input optional-param" id="agentReasoningEffort">' + renderSelectOptions(REASONING_EFFORTS, '') + '</select></label>' +
    '<label>Response Format<select class="editor-input optional-param" id="agentResponseFormatPreset"><option value="">none</option><option value="text">Text</option><option value="json_object">JSON object</option><option value="json_schema">JSON schema</option><option value="custom">Custom JSON</option></select></label>' +
    '<label>Choices (n)<input class="editor-input optional-param" id="agentChoiceCount" type="number" min="1" placeholder="1"></label>' +
    '<label>Stop Sequences<input class="editor-input optional-param" id="agentStopSequences" placeholder="END, ###, ..."></label>' +
    '<label>Service Tier<select class="editor-input optional-param" id="agentServiceTier">' + renderSelectOptions(SERVICE_TIERS, '') + '</select></label>' +
    '<label>Modalities<select class="editor-input optional-param" id="agentModalities"><option value="">none</option><option value="text">text</option><option value="text,audio">text + audio</option><option value="audio">audio only</option></select></label>' +
    '<label>Audio Voice<select class="editor-input optional-param" id="agentAudioVoice">' + renderSelectOptions(AUDIO_VOICES, '') + '</select></label>' +
    '<label>Audio Format<select class="editor-input optional-param" id="agentAudioFormat">' + renderSelectOptions(AUDIO_FORMATS, '') + '</select></label>' +
    '<label>Tool Choice<select class="editor-input optional-param" id="agentToolChoice"><option value="">none</option><option value="none">none / force no tools</option><option value="auto">auto</option><option value="required">required</option></select></label>' +
    '<label>Parallel Tool Calls<select class="editor-input optional-param" id="agentParallelToolCalls"><option value="">none</option><option value="true">true</option><option value="false">false</option></select></label>' +
    '<label>Logprobs<select class="editor-input optional-param" id="agentLogprobs"><option value="">none</option><option value="true">true</option><option value="false">false</option></select></label>' +
    '<label>Top Logprobs<input class="editor-input optional-param" id="agentTopLogprobs" type="number" min="1" max="20" placeholder="0-20"></label>' +
    '<label>Seed<input class="editor-input optional-param" id="agentSeed" type="number" step="1" placeholder="deprecated / testing"></label>' +
    '<label>Store<select class="editor-input optional-param" id="agentStore"><option value="">none</option><option value="true">true</option><option value="false">false</option></select></label>' +
    '<label>User<input class="editor-input optional-param" id="agentUser" placeholder="internal user/session id"></label>' +
    '<label>Stream<select class="editor-input optional-param" id="agentStream"><option value="">none</option><option value="true">true</option><option value="false">false</option></select></label>' +
    '<label class="checkbox-row"><input type="checkbox" id="agentStreamIncludeUsage"> Include usage in final stream chunk</label>' +
    '<label>Context Memory Mode<select class="editor-input optional-param" id="agentContextMode">' + renderValueLabelOptions(CONTEXT_MODES, '') + '</select></label>' +
    '<label>Previous Messages To Send<input class="editor-input optional-param" id="agentContextMaxMessages" type="number" min="0" placeholder="blank = no message cap"></label>' +
    '<label>Context Word Cap<input class="editor-input optional-param" id="agentContextMaxWords" type="number" min="1" placeholder="blank = no word cap"></label>' +
    '<div class="param-note wide">Context Memory controls previous session memory only. The current task or user prompt is always sent. Blank keeps the existing full-history behavior.</div>' +
    '<div class="param-note wide" id="agentParamHint">Parameter hints load after model selection.</div>' +
    '<label class="wide">Response Format JSON<textarea class="editor-textarea optional-param" id="agentResponseFormatJson" placeholder="{ &quot;type&quot;: &quot;json_schema&quot;, &quot;json_schema&quot;: { ... } }"></textarea></label>' +
    '<label class="wide">Metadata JSON<textarea class="editor-textarea optional-param" id="agentMetadata" placeholder="{ &quot;employee&quot;: &quot;agent-1&quot;, &quot;workflow&quot;: &quot;video-factory&quot; }"></textarea></label>' +
    '<label class="wide">Logit Bias JSON<textarea class="editor-textarea optional-param" id="agentLogitBias" placeholder="{ &quot;1234&quot;: -100 }"></textarea></label>' +
    '<label class="wide">Allowed Tools' + renderToolPicker([]) + '</label>' +
    '<label class="wide">System Prompt<textarea class="editor-textarea tall" id="agentSystemPrompt"></textarea></label>' +
    '<div class="editor-actions wide"><button class="mini-btn" data-action="saveAgentConfig">Save Agent</button><button class="mini-btn" data-action="createAgentConfig">Create As New</button><button class="mini-btn danger" data-action="deleteAgentConfig">Delete Agent</button><span id="agentEditorStatus" class="editor-status">Ready.</span></div></div></div>');
  fillAgentEditor(selectedAgentId);
}

export function fillAgentEditor(id) {
  selectedAgentId = id || '';
  const agent = selectedAgent();
  if (!id || !agent) {
    setValue('agentName', ''); setValue('agentProvider', 'OPENAI');
    const accountEl = $('#agentProviderAccount'); if (accountEl) accountEl.innerHTML = renderProviderAccountOptions('OPENAI', '');
    const modelEl = $('#agentModel'); if (modelEl) modelEl.innerHTML = renderModelOptions('OPENAI', 'gpt-4o');
    setValue('agentTemperature', '0.2'); setValue('agentTopP', ''); setValue('agentFrequencyPenalty', ''); setValue('agentPresencePenalty', '');
    setValue('agentMaxTokens', ''); setValue('agentMaxCompletionTokens', ''); setValue('agentReasoningEffort', '');
    setValue('agentOrganizationPath', '');
    setValue('agentResponseFormatPreset', ''); setValue('agentChoiceCount', ''); setValue('agentStopSequences', ''); setValue('agentServiceTier', '');
    setValue('agentModalities', ''); setValue('agentAudioVoice', ''); setValue('agentAudioFormat', ''); setValue('agentToolChoice', ''); setValue('agentParallelToolCalls', '');
    setValue('agentLogprobs', ''); setValue('agentTopLogprobs', ''); setValue('agentSeed', ''); setValue('agentStore', ''); setValue('agentUser', ''); setValue('agentStream', ''); setChecked('agentStreamIncludeUsage', false);
    setValue('agentContextMode', ''); setValue('agentContextMaxMessages', ''); setValue('agentContextMaxWords', '');
    setValue('agentResponseFormatJson', ''); setValue('agentMetadata', ''); setValue('agentLogitBias', ''); setValue('agentSystemPrompt', '');
    const toolEl = $('#agentToolPicker'); if (toolEl) toolEl.outerHTML = renderToolPicker([]);
    syncAgentParamHints(); markNoneControls(); setAgentStatus('Draft ready.'); return;
  }
  setValue('agentName', agent.name); setValue('agentProvider', agent.provider || 'OPENAI');
  const accountEl = $('#agentProviderAccount'); if (accountEl) accountEl.innerHTML = renderProviderAccountOptions(agent.provider || 'OPENAI', agent.providerAccountId || agent.providerAccount?.id || '');
  setValue('agentOrganizationPath', agent.organizationUnit?.path || '');
  const modelEl = $('#agentModel'); if (modelEl) modelEl.innerHTML = renderModelOptions(agent.provider || 'OPENAI', agent.model || '');
  setValue('agentTemperature', agent.temperature ?? '0.2'); setValue('agentTopP', agent.topP ?? ''); setValue('agentFrequencyPenalty', agent.frequencyPenalty ?? ''); setValue('agentPresencePenalty', agent.presencePenalty ?? '');
  setValue('agentMaxTokens', agent.maxTokens ?? ''); setValue('agentMaxCompletionTokens', agent.maxCompletionTokens ?? ''); setValue('agentReasoningEffort', agent.reasoningEffort || '');
  setValue('agentResponseFormatPreset', responsePreset(agent)); setValue('agentChoiceCount', agent.choiceCount ?? ''); setValue('agentStopSequences', (agent.stopSequences || []).join(', ')); setValue('agentServiceTier', agent.serviceTier || '');
  setValue('agentModalities', (agent.modalities || []).join(','));
  setValue('agentAudioVoice', agent.audio?.voice || ''); setValue('agentAudioFormat', agent.audio?.format || ''); setValue('agentToolChoice', toolChoicePreset(agent));
  setValue('agentParallelToolCalls', agent.parallelToolCalls === null || agent.parallelToolCalls === undefined ? '' : String(agent.parallelToolCalls));
  setValue('agentLogprobs', boolSelectValue(agent.logprobs)); setValue('agentTopLogprobs', agent.topLogprobs ?? ''); setValue('agentSeed', agent.seed ?? ''); setValue('agentStore', boolSelectValue(agent.store)); setValue('agentUser', agent.user || ''); setValue('agentStream', boolSelectValue(agent.stream)); setChecked('agentStreamIncludeUsage', Boolean(agent.streamOptions?.include_usage));
  setValue('agentContextMode', agent.contextMode || ''); setValue('agentContextMaxMessages', agent.contextMaxMessages ?? ''); setValue('agentContextMaxWords', agent.contextMaxWords ?? '');
  setValue('agentResponseFormatJson', jsonText(agent.responseFormat)); setValue('agentMetadata', jsonText(agent.metadata)); setValue('agentLogitBias', jsonText(agent.logitBias));
  const toolEl = $('#agentToolPicker'); if (toolEl) toolEl.outerHTML = renderToolPicker(agent?.allowedTools || agent?.tools || []);
  setValue('agentSystemPrompt', agent.systemPrompt ?? '');
  syncAgentParamHints(); markNoneControls(); setAgentStatus(protectedAgents.length ? 'Full record loaded.' : 'Loaded from public roster.');
}

function readAgentEditor() {
  const payload = {
    name: $('#agentName')?.value.trim() || '',
    provider: $('#agentProvider')?.value || 'OPENAI',
    providerAccountId: $('#agentProviderAccount')?.value || null,
    model: $('#agentModel')?.value || '',
    temperature: optionalNumber('agentTemperature')
  };
  const organizationPath = $('#agentOrganizationPath')?.value.trim() || '';
  if (organizationPath) payload.organizationPath = organizationPath;
  else if (selectedAgent()?.organizationUnitId) payload.organizationPath = '';

  addOptional(payload, 'maxTokens', optionalNumber('agentMaxTokens'));

  addOptional(payload, 'maxCompletionTokens', optionalNumber('agentMaxCompletionTokens'));

  addOptional(payload, 'topP', optionalNumber('agentTopP'));
  addOptional(payload, 'frequencyPenalty', optionalNumber('agentFrequencyPenalty'));
  addOptional(payload, 'presencePenalty', optionalNumber('agentPresencePenalty'));
  addOptional(payload, 'seed', optionalNumber('agentSeed'));
  addOptional(payload, 'reasoningEffort', $('#agentReasoningEffort')?.value || undefined);
  addOptional(payload, 'stopSequences', parseTools($('#agentStopSequences')?.value || ''), []);
  addOptional(payload, 'choiceCount', optionalNumber('agentChoiceCount'));
  addOptional(payload, 'serviceTier', $('#agentServiceTier')?.value || undefined);
  addOptional(payload, 'modalities', selectedArray('agentModalities'), []);
  addOptional(payload, 'toolChoice', $('#agentToolChoice')?.value ? { mode: $('#agentToolChoice')?.value } : undefined);
  addOptional(payload, 'parallelToolCalls', boolFromSelect('agentParallelToolCalls'));
  addOptional(payload, 'logprobs', boolFromSelect('agentLogprobs'));
  addOptional(payload, 'topLogprobs', optionalNumber('agentTopLogprobs'));
  addOptional(payload, 'store', boolFromSelect('agentStore'));
  addOptional(payload, 'user', $('#agentUser')?.value.trim() || undefined);
  addOptional(payload, 'stream', boolFromSelect('agentStream'));
  addOptional(payload, 'contextMode', $('#agentContextMode')?.value || undefined);
  addOptional(payload, 'contextMaxMessages', optionalNumber('agentContextMaxMessages'));
  addOptional(payload, 'contextMaxWords', optionalNumber('agentContextMaxWords'));

  const modalities = selectedArray('agentModalities') || [];
  const audioVoice = $('#agentAudioVoice')?.value || '';
  const audioFormat = $('#agentAudioFormat')?.value || '';
  const audio = {};
  if (audioVoice) audio.voice = audioVoice;
  if (audioFormat) audio.format = audioFormat;
  addOptional(payload, 'audio', modalities.includes('audio') && Object.keys(audio).length ? audio : undefined);
  addOptional(payload, 'streamOptions', boolFromSelect('agentStream') === true && $('#agentStreamIncludeUsage')?.checked ? { include_usage: true } : undefined);

  const preset = $('#agentResponseFormatPreset')?.value || '';
  let responseFormat;
  if (preset === 'text' || preset === 'json_object') responseFormat = { type: preset };
  else if (preset === 'json_schema' || preset === 'custom') responseFormat = parseJsonBox('agentResponseFormatJson', 'Response format JSON');
  else responseFormat = parseJsonBox('agentResponseFormatJson', 'Response format JSON');
  addOptional(payload, 'responseFormat', responseFormat);
  addOptional(payload, 'metadata', parseJsonBox('agentMetadata', 'Metadata JSON'));
  addOptional(payload, 'logitBias', parseJsonBox('agentLogitBias', 'Logit bias JSON'));

  payload.allowedTools = selectedTools();
  const prompt = $('#agentSystemPrompt')?.value;
  if (protectedAgents.length || prompt) payload.systemPrompt = prompt || '';
  return payload;
}

export function newAgentDraft() { selectedAgentId = ''; const select = $('#agentEditorSelect'); if (select) select.value = ''; fillAgentEditor(''); }
export async function loadAgentRecords() { try { setAgentStatus('Loading full records...'); const data = await api.adminAgents(); protectedAgents = data.agents || data || []; renderAgentDetailPanel(); setAgentStatus('Full records loaded.'); } catch (error) { setAgentStatus('Load failed: ' + error.message, true); } }
export async function saveAgentConfig() { const agent = selectedAgent(); if (!agent?.id) return setAgentStatus('Select an existing agent first.', true); try { setAgentStatus('Saving agent...'); await api.updateAgent(agent.id, readAgentEditor()); setAgentStatus('Agent saved.'); protectedAgents = []; } catch (error) { setAgentStatus('Save failed: ' + error.message, true); } }
export async function createAgentConfig() { try { const body = readAgentEditor(); if (!body.name || !body.model) return setAgentStatus('Agent name and model are required.', true); setAgentStatus('Creating agent...'); await api.createAgent(body); setAgentStatus('Agent created. Refreshing roster...'); protectedAgents = []; } catch (error) { setAgentStatus('Create failed: ' + error.message, true); } }
export async function deleteAgentConfig() { const agent = selectedAgent(); if (!agent?.id) return setAgentStatus('Select an agent to delete.', true); if (!confirm('Delete ' + agent.name + '?')) return; try { setAgentStatus('Deleting agent...'); await api.deleteAgent(agent.id); selectedAgentId = ''; protectedAgents = []; setAgentStatus('Agent deleted. Refresh roster when ready.'); } catch (error) { setAgentStatus('Delete failed: ' + error.message, true); } }
