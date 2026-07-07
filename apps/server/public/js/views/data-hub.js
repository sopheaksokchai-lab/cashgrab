import { api } from "../core/api.js";
import { esc, setHTML } from "../core/dom.js";

function card(title, value, note = "") {
  return '<div class="datahub-card"><b>' + esc(title) + '</b><strong>' + esc(value) + '</strong>' + (note ? '<span>' + esc(note) + '</span>' : '') + '</div>';
}

function folderRows(items) {
  return (items || []).map(item => '<tr><td>' + esc(item.name) + '</td><td>' + esc(String(item.childCount)) + '</td><td>' + esc(item.path) + '</td></tr>').join('');
}

export async function renderDataHub() {
  const root = document.getElementById('dataHubPanel');
  if (!root) return;
  root.innerHTML = '<div class="editor-status">Loading Data Hub...</div>';
  try {
    const overview = await api.dataHubOverview();
    const summary = overview.connectorSummary || {};
    const retention = overview.retention || {};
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
      '</div>' +
      '<div class="twocol datahub-sections">' +
        '<div class="info-box"><h4>Data Pipeline</h4><ol class="datahub-list"><li>Extract from agents, Office, CRM, BI, files, and Human Agents.</li><li>Clean and normalize into business records.</li><li>Store under agents and projects.</li><li>Explain in plain English for the control user.</li><li>Display in reports, dashboards, and trails.</li></ol></div>' +
        '<div class="info-box"><h4>Retention Defaults</h4><table><tbody>' +
          Object.entries(retention).map(([key, value]) => '<tr><th>' + esc(key) + '</th><td>' + esc(String(value)) + '</td></tr>').join('') +
        '</tbody></table></div>' +
      '</div>' +
      '<div class="info-box datahub-folder-box"><h4>Backend Folder Structure</h4><div class="editor-status">' + esc(overview.folders?.root || '') + '</div><table><thead><tr><th>Folder</th><th>Items</th><th>Path</th></tr></thead><tbody>' + folderRows(overview.folders?.items) + '</tbody></table></div>';
  } catch (error) {
    root.innerHTML = '<div class="view-error">Data Hub unavailable: ' + esc(error.message) + '</div>';
  }
}

export async function bootstrapDataHub() {
  await api.bootstrapDataHub();
  await renderDataHub();
}
