import { api } from "../core/api.js";
import { esc, setHTML } from "../core/dom.js";

function card(title, value, note = "") {
  return '<div class="datahub-card"><b>' + esc(title) + '</b><strong>' + esc(value) + '</strong>' + (note ? '<span>' + esc(note) + '</span>' : '') + '</div>';
}

function folderRows(items) {
  return (items || []).map(item => '<tr><td>' + esc(item.name) + '</td><td>' + esc(String(item.childCount)) + '</td><td>' + esc(item.path) + '</td></tr>').join('');
}

function humanRows(items) {
  if (!items?.length) return '<tr><td colspan="5">No human agents enrolled yet.</td></tr>';
  return items.map(agent => {
    const devices = agent.devices || [];
    const orgPath = agent.organizationUnit?.path || 'Unassigned';
    const deviceNames = devices.length ? devices.map(device => esc(device.deviceName) + ' / ' + esc(device.deviceKind || 'DEVICE') + ' / ' + esc(device.connectionMode || 'MANUAL') + ' / ' + esc(device.status)).join('<br>') : 'No device';
    return '<tr><td>' + esc(agent.displayName) + '</td><td>' + esc(agent.email || '-') + '</td><td>' + esc(orgPath) + '</td><td>' + deviceNames + '</td><td>' + esc(agent.status || '-') + '</td></tr>';
  }).join('');
}

function humanOptions(items) {
  if (!items?.length) return '<option value="">Create/register a Human Agent first</option>';
  return items.map(agent => '<option value="' + esc(agent.id) + '">' + esc(agent.displayName) + '</option>').join('');
}

function fileSourceRows(items) {
  if (!items?.length) return '<tr><td colspan="8">No file sources registered yet.</td></tr>';
  return items.map(source => {
    const owner = source.organizationUnit?.path || source.humanAgent?.displayName || source.projectKey || 'Unmapped';
    const count = source._count?.inventoryItems ?? 0;
    const last = source.lastScanAt ? new Date(source.lastScanAt).toLocaleString() : 'Never';
    return '<tr><td>' + esc(source.label) + '</td><td>' + esc(source.sourceType || '-') + '</td><td>' + esc(owner) + '</td><td>' + esc(String(count)) + '</td><td>' + esc(last) + '</td><td>' + esc(source.rootPath) + '</td><td><button class="mini-btn" data-action="scanFileSource" data-source-id="' + esc(source.id) + '">Scan</button></td><td><button class="mini-btn" data-action="extractFileSource" data-source-id="' + esc(source.id) + '">Extract</button></td></tr>';
  }).join('');
}

function cleanRecordRows(items) {
  if (!items?.length) return '<tr><td colspan="6">No clean records yet. Scan and extract a file source first.</td></tr>';
  return items.map(record => {
    const owner = record.organizationUnit?.path || record.humanAgent?.displayName || record.projectKey || 'Unmapped';
    return '<tr><td>' + esc(record.recordType) + '</td><td>' + esc(record.title) + '</td><td>' + esc(owner) + '</td><td>' + esc(record.summary || '-') + '</td><td>' + esc(record.sourcePath || '-') + '</td><td>' + esc(new Date(record.updatedAt).toLocaleString()) + '</td></tr>';
  }).join('');
}

function mappingRuleRows(items) {
  if (!items?.length) return '<tr><td colspan="5">No mapping rules yet.</td></tr>';
  return items.map(rule => {
    const target = rule.organizationUnit?.path || rule.humanAgent?.displayName || rule.projectKey || rule.recordType || 'No target';
    return '<tr><td>' + esc(rule.label) + '</td><td>' + esc(rule.matchType) + '</td><td>' + esc(rule.pattern) + '</td><td>' + esc(target) + '</td><td>' + esc(String(rule.priority)) + '</td></tr>';
  }).join('');
}

function taskRows(items) {
  if (!items?.length) return '<tr><td colspan="5">No human tasks yet.</td></tr>';
  return items.slice(0, 8).map(task => {
    const isWorkflowWait = task.status === 'WAITING_WORKFLOW' && task.sessionId && task.targetAgentId;
    const actions = isWorkflowWait
      ? '<button class="mini-btn" data-action="approveHumanTask" data-task-id="' + esc(task.id) + '">Approve</button><button class="mini-btn" data-action="respondHumanTask" data-task-id="' + esc(task.id) + '">Respond</button>'
      : '-';
    return '<tr><td>' + esc(task.title) + '</td><td>' + esc(task.assigneeHumanAgent?.displayName || 'Unassigned') + '</td><td>' + esc(task.status) + '</td><td>' + esc(task.updatedAt ? new Date(task.updatedAt).toLocaleString() : '-') + '</td><td>' + actions + '</td></tr>';
  }).join('');
}

function trailRows(items) {
  if (!items?.length) return '<tr><td colspan="4">No readable trails yet.</td></tr>';
  return items.slice(0, 8).map(entry => '<tr><td>' + esc(entry.trailType) + '</td><td>' + esc(entry.title) + '</td><td>' + esc(entry.summary || '-') + '</td><td>' + esc(new Date(entry.createdAt).toLocaleString()) + '</td></tr>').join('');
}

export async function renderDataHub() {
  const root = document.getElementById('dataHubPanel');
  if (!root) return;
  root.innerHTML = '<div class="editor-status">Loading Data Hub...</div>';
  try {
    const [overview, humanData, fileSourceData, cleanData, mappingData, taskData, trailData] = await Promise.all([
      api.dataHubOverview(),
      api.humanAgents(),
      api.fileSources(),
      api.cleanRecords(50),
      api.mappingRules(),
      api.humanTasks(),
      api.auditTrails(50)
    ]);
    const summary = overview.connectorSummary || {};
    const retention = overview.retention || {};
    const humanSummary = overview.humanAgents || {};
    root.innerHTML =
      '<div class="datahub-hero">' +
        '<div><h2>Central Data Hub</h2><p>Everything produced or passed through the company becomes readable, searchable, and tied back to agents, projects, and workflows.</p></div>' +
        '<button class="mini-btn" data-action="bootstrapDataHub">Create / Repair Folders</button>' +
      '</div>' +
      '<div class="datahub-grid">' +
        card('Connectors', String(summary.total || 0), 'Office, CRM, BI, on-prem') +
        card('Configured', String(summary.configured || 0), 'ready for live handlers') +
        card('Ready For Input', String(summary.readyForConfig || 0), 'waiting for credentials/paths') +
        card('Planned', String(summary.planned || 0), 'framework placeholders') +
        card('Human Agents', String(humanSummary.total || 0), String(humanSummary.devices || 0) + ' enrolled devices') +
        card('File Sources', String(overview.fileSources?.total || 0), 'shared folders / NAS / local paths') +
        card('Clean Records', String(overview.cleanRecords?.total || 0), String(overview.cleanRecords?.openTasks || 0) + ' open tasks') +
      '</div>' +
      '<div class="twocol datahub-sections">' +
        '<div class="info-box"><h4>Data Pipeline</h4><ol class="datahub-list"><li>Extract from agents, Office, CRM, BI, files, and Human Agents.</li><li>Clean and normalize into business records.</li><li>Store under agents and projects.</li><li>Explain in plain English for the control user.</li><li>Display in reports, dashboards, and trails.</li></ol></div>' +
        '<div class="info-box"><h4>Retention Defaults</h4><table><tbody>' +
          Object.entries(retention).map(([key, value]) => '<tr><th>' + esc(key) + '</th><td>' + esc(String(value)) + '</td></tr>').join('') +
        '</tbody></table></div>' +
      '</div>' +
      '<div class="info-box human-agent-box"><div class="section-head"><h4>Human Agents</h4><button class="mini-btn" data-action="registerLocalHumanDevice">Register This PC</button></div><div class="editor-status" id="humanAgentStatus">Human Agent = person + approved company device/app/file work activity.</div>' +
        '<div class="human-device-form">' +
          '<select class="editor-input" id="humanDeviceAgent">' + humanOptions(humanData.humanAgents || []) + '</select>' +
          '<input class="editor-input" id="humanDeviceName" placeholder="Mobile device name, e.g. Ray iPhone">' +
          '<select class="editor-input" id="humanDeviceKind"><option value="IOS">iOS</option><option value="ANDROID">Android</option><option value="MAC">Mac</option><option value="WINDOWS_PC">Windows PC</option><option value="LINUX">Linux</option><option value="OTHER">Other</option></select>' +
          '<select class="editor-input" id="humanDeviceConnectionMode"><option value="MOBILE_RUNTIME">Mobile Runtime</option><option value="MDM">MDM</option><option value="MICROSOFT_365">Microsoft 365</option><option value="GOOGLE_WORKSPACE">Google Workspace</option><option value="WEBHOOK">Webhook</option><option value="MANUAL">Manual</option></select>' +
          '<button class="mini-btn" data-action="addHumanMobileDevice">Add Device</button>' +
        '</div>' +
        '<table><thead><tr><th>Name</th><th>Email</th><th>Organization</th><th>Devices</th><th>Status</th></tr></thead><tbody>' + humanRows(humanData.humanAgents || []) + '</tbody></table></div>' +
      '<div class="info-box file-source-box"><div class="section-head"><h4>Company File Sources</h4><button class="mini-btn" data-action="createFileSource">Add Folder Source</button></div><div class="editor-status" id="fileSourceStatus">Register any shared folder, NAS, mapped drive, OneDrive sync folder, or local folder. Scans are read-only metadata inventory.</div>' +
        '<div class="file-source-form">' +
          '<input class="editor-input" id="fileSourceLabel" placeholder="Label, e.g. Finance Shared Drive">' +
          '<input class="editor-input" id="fileSourcePath" placeholder="Folder path, e.g. \\\\SERVER01\\Finance or C:\\\\CompanyFiles">' +
          '<select class="editor-input" id="fileSourceType"><option value="SHARED_FOLDER">Shared Folder</option><option value="NAS">NAS</option><option value="LOCAL_FOLDER">Local Folder</option><option value="SHAREPOINT_SYNC">SharePoint Sync</option><option value="ONEDRIVE_SYNC">OneDrive Sync</option><option value="DROPBOX_SYNC">Dropbox Sync</option><option value="GOOGLE_DRIVE_SYNC">Google Drive Sync</option><option value="OTHER">Other</option></select>' +
          '<input class="editor-input" id="fileSourceOrgPath" placeholder="Optional org path, e.g. HHH Holdings / Tan Pte Ltd / Finance">' +
          '<input class="editor-input" id="fileSourceProjectKey" placeholder="Optional project key, e.g. project-hotel-expansion">' +
          '<input class="editor-input" id="fileSourceMaxDepth" type="number" min="1" max="20" placeholder="Depth 4">' +
          '<input class="editor-input" id="fileSourceMaxFiles" type="number" min="1" max="100000" placeholder="Max files 2000">' +
        '</div>' +
        '<table><thead><tr><th>Label</th><th>Type</th><th>Mapped To</th><th>Items</th><th>Last Scan</th><th>Path</th><th>Scan</th><th>Extract</th></tr></thead><tbody>' + fileSourceRows(fileSourceData.fileSources || []) + '</tbody></table></div>' +
      '<div class="info-box mapping-rule-box"><div class="section-head"><h4>Mapping Rules</h4><button class="mini-btn" data-action="createMappingRule">Add Mapping Rule</button></div><div class="editor-status" id="mappingRuleStatus">Rules turn messy paths into company/project/owner mappings during extraction.</div>' +
        '<div class="file-source-form">' +
          '<input class="editor-input" id="mappingRuleLabel" placeholder="Label, e.g. Finance folders">' +
          '<input class="editor-input" id="mappingRulePattern" placeholder="Path contains, e.g. Finance or 客户">' +
          '<select class="editor-input" id="mappingRuleMatch"><option value="CONTAINS">Contains</option><option value="STARTS_WITH">Starts With</option><option value="ENDS_WITH">Ends With</option><option value="REGEX">Regex</option></select>' +
          '<input class="editor-input" id="mappingRuleOrgPath" placeholder="Org path target">' +
          '<input class="editor-input" id="mappingRuleProjectKey" placeholder="Project key target">' +
          '<input class="editor-input" id="mappingRuleRecordType" placeholder="Record type override, optional">' +
        '</div>' +
        '<table><thead><tr><th>Label</th><th>Match</th><th>Pattern</th><th>Target</th><th>Priority</th></tr></thead><tbody>' + mappingRuleRows(mappingData.mappingRules || []) + '</tbody></table></div>' +
      '<div class="twocol datahub-sections">' +
        '<div class="info-box"><h4>Clean Records</h4><table><thead><tr><th>Type</th><th>Title</th><th>Mapped To</th><th>Summary</th><th>Source</th><th>Updated</th></tr></thead><tbody>' + cleanRecordRows(cleanData.cleanRecords || []) + '</tbody></table></div>' +
        '<div class="info-box"><h4>Human Tasks + Trails</h4><table><thead><tr><th>Task</th><th>Owner</th><th>Status</th><th>Updated</th><th>Action</th></tr></thead><tbody>' + taskRows(taskData.humanTasks || []) + '</tbody></table><table><thead><tr><th>Trail</th><th>Title</th><th>Summary</th><th>Time</th></tr></thead><tbody>' + trailRows(trailData.auditTrails || []) + '</tbody></table></div>' +
      '</div>' +
      '<div class="info-box datahub-folder-box"><h4>Backend Folder Structure</h4><div class="editor-status">' + esc(overview.folders?.root || '') + '</div><table><thead><tr><th>Folder</th><th>Items</th><th>Path</th></tr></thead><tbody>' + folderRows(overview.folders?.items) + '</tbody></table></div>';
  } catch (error) {
    root.innerHTML = '<div class="view-error">Data Hub unavailable: ' + esc(error.message) + '</div>';
  }
}

export async function approveHumanTask(source) {
  const id = source?.dataset?.taskId || '';
  if (!id) return;
  await api.respondHumanTask(id, { action: 'APPROVE' });
  await renderDataHub();
}

export async function respondHumanTask(source) {
  const id = source?.dataset?.taskId || '';
  if (!id) return;
  const prompt = window.prompt('Write the human response / next-step prompt for the workflow:') || '';
  if (!prompt.trim()) return;
  await api.respondHumanTask(id, { action: 'RESPOND', prompt });
  await renderDataHub();
}

export async function bootstrapDataHub() {
  await api.bootstrapDataHub();
  await renderDataHub();
}

export async function registerLocalHumanDevice() {
  const status = document.getElementById('humanAgentStatus');
  if (status) status.textContent = 'Registering this PC...';
  await api.registerLocalHumanDevice({});
  await renderDataHub();
}

export async function addHumanMobileDevice() {
  const status = document.getElementById('humanAgentStatus');
  const humanAgentId = document.getElementById('humanDeviceAgent')?.value || '';
  const deviceName = document.getElementById('humanDeviceName')?.value.trim() || '';
  const deviceKind = document.getElementById('humanDeviceKind')?.value || 'IOS';
  const connectionMode = document.getElementById('humanDeviceConnectionMode')?.value || 'MOBILE_RUNTIME';
  if (!humanAgentId) {
    if (status) status.textContent = 'Select a Human Agent first.';
    return;
  }
  if (status) status.textContent = 'Adding device...';
  await api.addHumanDevice(humanAgentId, {
    deviceName,
    deviceKind,
    osFamily: deviceKind === 'IOS' ? 'IOS' : deviceKind === 'ANDROID' ? 'ANDROID' : deviceKind === 'MAC' ? 'MACOS' : deviceKind === 'WINDOWS_PC' ? 'WINDOWS' : deviceKind,
    connectionMode
  });
  await renderDataHub();
}

export async function createFileSource() {
  const status = document.getElementById('fileSourceStatus');
  const body = {
    label: document.getElementById('fileSourceLabel')?.value.trim() || '',
    rootPath: document.getElementById('fileSourcePath')?.value.trim() || '',
    sourceType: document.getElementById('fileSourceType')?.value || 'SHARED_FOLDER',
    organizationPath: document.getElementById('fileSourceOrgPath')?.value.trim() || '',
    projectKey: document.getElementById('fileSourceProjectKey')?.value.trim() || '',
    maxDepth: document.getElementById('fileSourceMaxDepth')?.value || undefined,
    maxFiles: document.getElementById('fileSourceMaxFiles')?.value || undefined
  };
  if (!body.label || !body.rootPath) {
    if (status) status.textContent = 'Label and folder path are required.';
    return;
  }
  if (status) status.textContent = 'Adding folder source...';
  try {
    await api.createFileSource(body);
    await renderDataHub();
  } catch (error) {
    if (status) status.textContent = 'Add failed: ' + error.message;
  }
}

export async function scanFileSource(source) {
  const status = document.getElementById('fileSourceStatus');
  const id = source?.dataset?.sourceId || '';
  if (!id) return;
  if (status) status.textContent = 'Scanning folder source read-only...';
  try {
    const result = await api.scanFileSource(id);
    if (status) status.textContent = 'Scan complete: ' + String(result.summary?.discovered || 0) + ' items found.';
    await renderDataHub();
  } catch (error) {
    if (status) status.textContent = 'Scan failed: ' + error.message;
  }
}

export async function extractFileSource(source) {
  const status = document.getElementById('fileSourceStatus');
  const id = source?.dataset?.sourceId || '';
  if (!id) return;
  if (status) status.textContent = 'Extracting clean records...';
  try {
    const result = await api.extractFileSource(id);
    if (status) status.textContent = 'Extraction complete: ' + String(result.summary?.extracted || 0) + ' clean records.';
    await renderDataHub();
  } catch (error) {
    if (status) status.textContent = 'Extraction failed: ' + error.message;
  }
}

export async function createMappingRule() {
  const status = document.getElementById('mappingRuleStatus');
  const body = {
    label: document.getElementById('mappingRuleLabel')?.value.trim() || '',
    pattern: document.getElementById('mappingRulePattern')?.value.trim() || '',
    matchType: document.getElementById('mappingRuleMatch')?.value || 'CONTAINS',
    organizationPath: document.getElementById('mappingRuleOrgPath')?.value.trim() || '',
    projectKey: document.getElementById('mappingRuleProjectKey')?.value.trim() || '',
    recordType: document.getElementById('mappingRuleRecordType')?.value.trim() || ''
  };
  if (!body.label || !body.pattern) {
    if (status) status.textContent = 'Label and pattern are required.';
    return;
  }
  if (status) status.textContent = 'Adding mapping rule...';
  try {
    await api.createMappingRule(body);
    await renderDataHub();
  } catch (error) {
    if (status) status.textContent = 'Mapping failed: ' + error.message;
  }
}
