import { api } from "../core/api.js";
import { esc } from "../core/dom.js";

function statusClass(status) {
  if (status === 'CONFIGURED') return 'ok';
  if (status === 'NEEDS_ATTENTION') return 'bad';
  return 'editor-status';
}

function fieldInput(connector, field) {
  const config = connector.config || {};
  const value = config[field.key] || '';
  const tag = field.type === 'textarea' ? 'textarea' : 'input';
  const type = field.type === 'password' ? 'password' : field.type === 'number' ? 'number' : field.type === 'url' ? 'url' : 'text';
  const required = field.required ? ' required' : '';
  const placeholder = field.placeholder ? ' placeholder="' + esc(field.placeholder) + '"' : '';
  const attrs = ' class="editor-input connector-field" data-role="connectorField" data-connector-id="' + esc(connector.id) + '" data-field-key="' + esc(field.key) + '"' + required + placeholder;
  if (tag === 'textarea') return '<label>' + esc(field.label) + (field.required ? ' *' : '') + '<textarea' + attrs + '>' + esc(value) + '</textarea></label>';
  return '<label>' + esc(field.label) + (field.required ? ' *' : '') + '<input type="' + type + '"' + attrs + ' value="' + esc(value) + '"></label>';
}

function connectorFields(connector) {
  const fields = connector.configFields || [];
  if (!fields.length) return '<div class="editor-status">No structured fields yet. Use notes for setup details.</div>';
  return '<div class="connector-config-grid">' + fields.map(field => fieldInput(connector, field)).join('') + '</div>';
}

function connectorCard(connector) {
  return '<div class="integration-card">' +
    '<div class="integration-head"><div><b>' + esc(connector.name) + '</b><span>' + esc(connector.group) + ' / ' + esc(connector.lane) + '</span></div><strong class="' + esc(statusClass(connector.status)) + '">' + esc(connector.status) + '</strong></div>' +
    '<p>' + esc(connector.description) + '</p>' +
    '<div class="integration-tags">' + (connector.extracts || []).map(item => '<span>' + esc(item) + '</span>').join('') + '</div>' +
    '<details><summary>Connection inputs needed</summary><ul>' + (connector.requiredInputs || []).map(item => '<li>' + esc(item) + '</li>').join('') + '</ul></details>' +
    '<details open><summary>Connection fields</summary>' + connectorFields(connector) + '</details>' +
    '<label class="integration-notes">Notes<textarea class="editor-textarea" data-role="connectorNotes" data-connector-id="' + esc(connector.id) + '">' + esc(connector.notes || '') + '</textarea></label>' +
    '<div class="integration-actions">' +
      '<select class="editor-input" data-role="connectorStatus" data-connector-id="' + esc(connector.id) + '">' +
        ['PLANNED', 'READY_FOR_CONFIG', 'CONFIGURED', 'NEEDS_ATTENTION'].map(value => '<option value="' + value + '"' + (connector.status === value ? ' selected' : '') + '>' + value + '</option>').join('') +
      '</select>' +
      '<button class="mini-btn" data-action="saveConnector" data-connector-id="' + esc(connector.id) + '">Save</button>' +
      '<button class="mini-btn" data-action="testConnector" data-connector-id="' + esc(connector.id) + '">Test</button>' +
      '<button class="mini-btn" data-action="syncConnector" data-connector-id="' + esc(connector.id) + '">Run Sync</button>' +
    '</div>' +
  '</div>';
}

export async function renderIntegrations(message = '') {
  const root = document.getElementById('integrationPanel');
  if (!root) return;
  root.innerHTML = '<div class="editor-status">Loading integrations...</div>';
  try {
    const data = await api.dataHubConnectors();
    const connectors = data.connectors || [];
    const groups = [...new Set(connectors.map(connector => connector.group))];
    root.innerHTML =
      '<div class="datahub-hero">' +
        '<div><h2>Connections Ready For Input</h2><p>Cloud and on-prem connectors are staged here. Add credentials, paths, or Human Agent runtimes later; the framework is already mapped.</p></div>' +
        '<button class="mini-btn" data-action="bootstrapDataHub">Create / Repair Data Folders</button>' +
      '</div>' +
      (message ? '<div class="param-note">' + esc(message) + '</div>' : '') +
      groups.map(group => '<div class="integration-group"><h3>' + esc(group) + '</h3><div class="integration-grid">' + connectors.filter(connector => connector.group === group).map(connectorCard).join('') + '</div></div>').join('');
  } catch (error) {
    root.innerHTML = '<div class="view-error">Integrations unavailable: ' + esc(error.message) + '</div>';
  }
}

function connectorValues(id) {
  const config = {};
  document.querySelectorAll('[data-role="connectorField"][data-connector-id="' + CSS.escape(id) + '"]').forEach(field => {
    config[field.dataset.fieldKey] = field.value || '';
  });
  return {
    notes: document.querySelector('[data-role="connectorNotes"][data-connector-id="' + CSS.escape(id) + '"]')?.value || '',
    status: document.querySelector('[data-role="connectorStatus"][data-connector-id="' + CSS.escape(id) + '"]')?.value || 'READY_FOR_CONFIG',
    config,
  };
}

export async function saveConnector(source) {
  const id = source?.dataset.connectorId;
  if (!id) return;
  await api.updateDataHubConnector(id, connectorValues(id));
  await renderIntegrations('Connector saved.');
}

export async function testConnector(source) {
  const id = source?.dataset.connectorId;
  if (!id) return;
  const result = await api.testDataHubConnector(id);
  await renderIntegrations(result.message || 'Connector test logged.');
}

export async function syncConnector(source) {
  const id = source?.dataset.connectorId;
  if (!id) return;
  const result = await api.syncDataHubConnector(id);
  await renderIntegrations(result.message || 'Connector sync logged.');
}
