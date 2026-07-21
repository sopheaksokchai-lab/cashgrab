import { api } from './core/api.js';
import { state } from './core/state.js';
import { $, isolate, setHTML, setText, viewError } from './core/dom.js';
import { registerActions, runAction } from './core/actions.js';
import { initHotkeys } from './core/hotkeys.js';
import { initTabs, setTab } from './core/tabs.js';
import { disableFullControlMode, fillGodModeAgentSelects, gmDirect, gmForceHop, gmKill, gmPeek, toggleGodMode } from './core/godmode.js';
import { addCustomTool, closeAgentDetails, createAgentConfig, deleteAgentConfig, fillAgentEditor, loadAgentRecords, newAgentDraft, openAgentDetails, renderAgentCards, renderAgentDetailPanel, saveAgentConfig, syncAgentOptionalDisplays, syncModelCatalog, syncToolPicker } from './views/agents.js';
import { updateReports } from './views/reports.js';
import { loadSessionDetail, refreshRuns } from './views/runs.js';
import { handleScriptImportFile, importScriptBlueprint, renderScriptImport } from './views/script-import.js';
import { createProviderAccount, deleteProviderAccount, refreshProviderAccounts, renderHotkeys, resetHotkeys, saveAppSettings } from './views/settings.js';
import { addHumanMobileDevice, approveHumanTask, bootstrapDataHub, createFileSource, createMappingRule, extractFileSource, registerLocalHumanDevice, renderDataHub, respondHumanTask, scanFileSource } from './views/data-hub.js';
import { renderIntegrations, saveConnector, syncConnector, testConnector } from './views/integrations.js';
import { chooseWorkflowWorkingDirectory, createLineConfig, createWorkflowConfig, createWorkflowConnection, createWorkflowNode, createWorkflowTrigger, deleteLineConfig, deleteSelectedWorkflowNode, deleteWorkflowConfig, deleteWorkflowConnection, deleteWorkflowNode, deleteWorkflowTrigger, drawWorkflowLines, fillLineEditor, fireWorkflowTrigger, newLineDraft, newWorkflowConnectionDraft, newWorkflowNodeDraft, renderFactoryStatus, renderWorkflowCanvases, renderWorkflowTable, renderWorkflowTriggers, saveLineConfig, saveWorkflowConnection, saveWorkflowNode, saveWorkflowWorkingDirectory, selectWorkflowConnection, selectWorkflowNode, setSelectedWorkflow, showWorkflowError, syncLineRuleControls, syncWorkflowOptionalDisplays, validateWorkflow } from './views/workflows.js';
import { addPromptFiles, addPromptFolder, closeAgentPicker, handlePromptAttachmentInput, openAgentPicker, openOutputFolder, sendOutputToAgent, sendWorkflowPrompt } from './components/prompt-console.js';
import { addWorkflowLaunchFiles, addWorkflowLaunchFolder, chooseWorkflowLaunchMemory, clearWorkflowLaunchMemory, closeWorkflowLauncher, handleWorkflowLaunchAttachmentInput, handleWorkflowLaunchMemoryInput, openWorkflowLauncher, selectWorkflowForLaunch, selectWorkflowLaunchAgent, startWorkflowLaunch, toggleWorkflowLaunchMemoryField } from './components/workflow-launcher.js';
import { closeSessionKiller, killSelectedSession, openSessionKiller } from './components/session-killer.js';
import { initFootbmacMovementPrompt } from './components/footbmac-movement-prompt.js';

async function openFullPrompt(source) {
  const module = await import('./components/full-prompt.js');
  module.openFullPrompt(source);
}

async function closeFullPrompt() {
  const module = await import('./components/full-prompt.js');
  module.closeFullPrompt();
}

async function openRunSession(source) {
  const module = await import('./components/full-prompt.js');
  await module.openSessionPrompt(source);
}

async function refreshAgents(options = {}) {
  return isolate('agents refresh', async () => {
    state.localModels = (await api.localModels()).models || [];
    state.tools = (await api.adminTools()).tools || state.tools || [];
    state.agents = await api.agents();
    setHTML('sysDb', '<span class="ok">CONNECTED</span>');
    renderAgentCards('agentCards');
    renderAgentCards('agentsTabCards');
    fillGodModeAgentSelects();
    if (options.renderEditor || !$('#agentEditorSelect')) renderAgentDetailPanel();
    updateReports();
  }, error => {
    setHTML('sysDb', '<span class="bad">OFFLINE</span>');
    setHTML('agentCards', viewError('Cannot reach database: ' + error.message));
  });
}

async function refreshWorkflow(options = {}) {
  return isolate('workflow refresh', async () => {
    state.workflows = await api.workflows();
    state.humanAgents = (await api.humanAgents()).humanAgents || [];
    if (!state.selectedWorkflowId) {
      const savedWorkflowId = localStorage.getItem('boardroomSelectedWorkflowId') || '';
      state.selectedWorkflowId = state.workflows.some(workflow => String(workflow.id) === String(savedWorkflowId))
        ? savedWorkflowId
        : (state.workflows[0]?.id || '');
    }
    state.workflowGraph = normalizeWorkflowGraph(await api.workflow(state.selectedWorkflowId));
    state.tools = (await api.adminTools()).tools || [];
    state.workflowLines = state.workflowGraph.model === 'nodes'
      ? (state.workflowGraph.connections || []).map(connection => ({ ...connection, lineType: 'CONNECTOR' }))
      : (state.workflowGraph.lines || []);
    state.workflowTriggers = state.selectedWorkflowId ? (await api.triggers(state.selectedWorkflowId)).triggers || [] : [];
    state.factoryStatus = await api.factoryStatus();
    renderWorkflowCanvases();
    if (options.renderEditor || !$('#lineEditorSelect')) renderWorkflowTable();
    else { renderWorkflowTriggers(); renderFactoryStatus(); }
    updateReports();
  }, showWorkflowError);
}

function normalizeWorkflowGraph(graph) {
  if (Array.isArray(graph)) return { model: 'legacy-lines', nodes: [], connections: [], lines: graph };
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const connections = Array.isArray(graph?.connections) ? graph.connections : [];
  const lines = Array.isArray(graph?.lines) ? graph.lines : [];
  const model = graph?.model === 'nodes' || (graph?.model !== 'legacy-lines' && (nodes.length || connections.length))
    ? 'nodes'
    : 'legacy-lines';
  return { ...(graph || {}), model, nodes, connections, lines };
}

async function refreshAgentsAndWorkflow(options = {}) {
  await Promise.allSettled([refreshAgents(options), refreshWorkflow(options)]);
}

export async function refreshAll(options = {}) {
  await Promise.allSettled([refreshProviderAccounts(), refreshAgentsAndWorkflow(options), refreshRuns()]);
}

async function newRun() {
  openWorkflowLauncher();
}

function viewDetails() { setTab('agents'); }

function exportReport() {
  const text = 'Boardroom report\nAgents: ' + state.agents.length + '\nWorkflow lines: ' + state.workflowLines.length + '\nRecent events: ' + state.lastRuns.length;
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'boardroom-report.txt';
  link.click();
  URL.revokeObjectURL(url);
}

function stub(page) { alert(page + ' - coming in the next build.'); }

function registerDashboardActions() {
  registerActions({
    tabOverview: { label: 'Overview Tab', group: 'Navigation', key: 'Ctrl+1', run: () => setTab('overview') },
    tabAgents: { label: 'Agents Tab', group: 'Navigation', key: 'Ctrl+2', run: () => setTab('agents') },
    tabWorkflows: { label: 'Workflows Tab', group: 'Navigation', key: 'Ctrl+3', run: () => setTab('workflows') },
    tabRuns: { label: 'Runs / Logs Tab', group: 'Navigation', key: 'Ctrl+4', run: () => setTab('runs') },
    tabReports: { label: 'Reports Tab', group: 'Navigation', key: 'Ctrl+5', run: () => setTab('reports') },
    tabDataHub: { label: 'Data Hub Tab', group: 'Navigation', key: 'Ctrl+6', run: () => setTab('data-hub') },
    tabIntegrations: { label: 'Integrations Tab', group: 'Navigation', key: 'Ctrl+7', run: () => setTab('integrations') },
    tabScriptImport: { label: 'Script Import Tab', group: 'Navigation', key: 'Ctrl+8', run: () => setTab('script-import') },
    tabSettings: { label: 'Settings Tab', group: 'Navigation', key: 'Ctrl+9', run: () => setTab('settings') },
    tabHelp: { label: 'Help Tab', group: 'Navigation', key: 'F1', run: () => setTab('help') },
    tabExit: { label: 'Exit Tab', group: 'Navigation', key: 'Ctrl+Q', run: () => setTab('exit') },
    toggleGodMode: { label: 'Toggle God Mode', group: 'Interface', key: '', hotkey: false, run: toggleGodMode },
    newRun: { label: 'Run Workflow', group: 'Primary Actions', key: 'F2', run: newRun },
    viewDetails: { label: 'View Details', group: 'Primary Actions', key: 'F3', run: viewDetails },
    editWorkflow: { label: 'Edit Workflow', group: 'Primary Actions', key: 'F4', run: () => setTab('workflows') },
    refreshAll: { label: 'Refresh', group: 'Primary Actions', key: 'F5', run: refreshAll },
    exportReport: { label: 'Export Report', group: 'Primary Actions', key: 'F6', run: exportReport },
    agentDetails: { label: 'Agent Detail Buttons', group: 'Primary Actions', key: 'Ctrl+A', run: source => source?.dataset?.agent ? openAgentDetails(source) : viewDetails() },
    gmPeek: { label: 'Control Peek', group: 'Control Console', key: 'Ctrl+P', run: gmPeek },
    gmKill: { label: 'Control Kill Switch', group: 'Control Console', key: 'Ctrl+K', run: gmKill },
    gmForceHop: { label: 'Control Force Hop', group: 'Control Console', key: 'Ctrl+H', run: gmForceHop },
    gmDirect: { label: 'Control Direct Line', group: 'Control Console', key: 'Ctrl+D', run: gmDirect },
    resetHotkeys: { label: 'Reset Hotkeys', group: 'Settings', key: 'Ctrl+R', run: resetHotkeys },
    refreshHotkeys: { label: 'Refresh Hotkey List', group: 'Settings', key: 'Ctrl+L', run: renderHotkeys },
    saveAppSettings: { label: 'Save Options', group: 'Settings', key: '', hotkey: false, run: saveAppSettings },
    createProviderAccount: { label: 'Create Provider Account', group: 'Settings', key: '', hotkey: false, run: async () => { await createProviderAccount(); await refreshAgents({ renderEditor: true }); } },
    deleteProviderAccount: { label: 'Delete Provider Account', group: 'Settings', key: '', hotkey: false, run: async source => { await deleteProviderAccount(source); await refreshAgents({ renderEditor: true }); } },
    newAgentDraft: { label: 'New Agent Draft', group: 'Agent Editor', key: 'Ctrl+N', run: newAgentDraft },
    addCustomTool: { label: 'Add Custom Tool', group: 'Agent Editor', key: '', hotkey: false, run: addCustomTool },
    loadAgentRecords: { label: 'Load Full Agent Records', group: 'Agent Editor', key: 'Ctrl+Shift+L', run: loadAgentRecords },
    saveAgentConfig: { label: 'Save Agent Config', group: 'Agent Editor', key: 'Ctrl+S', run: async () => { await saveAgentConfig(); await refreshAgents(); } },
    createAgentConfig: { label: 'Create Agent Config', group: 'Agent Editor', key: 'Ctrl+Shift+S', run: async () => { await createAgentConfig(); await refreshAgents({ renderEditor: true }); } },
    deleteAgentConfig: { label: 'Delete Agent Config', group: 'Agent Editor', key: 'Ctrl+Delete', run: async () => { await deleteAgentConfig(); await refreshAgents({ renderEditor: true }); } },
    createWorkflowConfig: { label: 'Create Workflow', group: 'Workflow Editor', key: '', hotkey: false, run: async () => { if (await createWorkflowConfig()) await refreshWorkflow({ renderEditor: true }); } },
    chooseWorkflowWorkingDirectory: { label: 'Choose Workflow Folder', group: 'Workflow Editor', key: '', hotkey: false, run: chooseWorkflowWorkingDirectory },
    saveWorkflowWorkingDirectory: { label: 'Save Workflow Folder', group: 'Workflow Editor', key: '', hotkey: false, run: saveWorkflowWorkingDirectory },
    deleteWorkflowConfig: { label: 'Delete Workflow', group: 'Workflow Editor', key: '', hotkey: false, run: async () => { if (await deleteWorkflowConfig()) await refreshWorkflow({ renderEditor: true }); } },
    createWorkflowNode: { label: 'Create Workflow Node', group: 'Workflow Editor', key: '', hotkey: false, run: async () => { await createWorkflowNode(); await refreshWorkflow({ renderEditor: true }); } },
    saveWorkflowNode: { label: 'Save Workflow Node', group: 'Workflow Editor', key: '', hotkey: false, run: saveWorkflowNode },
    selectWorkflowNode: { label: 'Select Workflow Node', group: 'Workflow Editor', key: '', hotkey: false, run: selectWorkflowNode },
    newWorkflowNodeDraft: { label: 'New Workflow Node Draft', group: 'Workflow Editor', key: '', hotkey: false, run: newWorkflowNodeDraft },
    deleteSelectedWorkflowNode: { label: 'Delete Selected Workflow Node', group: 'Workflow Editor', key: '', hotkey: false, run: deleteSelectedWorkflowNode },
    createWorkflowConnection: { label: 'Create Workflow Connector', group: 'Workflow Editor', key: '', hotkey: false, run: async () => { await createWorkflowConnection(); await refreshWorkflow({ renderEditor: true }); } },
    saveWorkflowConnection: { label: 'Save Workflow Connector', group: 'Workflow Editor', key: '', hotkey: false, run: saveWorkflowConnection },
    selectWorkflowConnection: { label: 'Select Workflow Connector', group: 'Workflow Editor', key: '', hotkey: false, run: selectWorkflowConnection },
    newWorkflowConnectionDraft: { label: 'New Workflow Connector Draft', group: 'Workflow Editor', key: '', hotkey: false, run: newWorkflowConnectionDraft },
    deleteWorkflowNode: { label: 'Delete Workflow Node', group: 'Workflow Editor', key: '', hotkey: false, run: async source => { await deleteWorkflowNode(source); await refreshWorkflow({ renderEditor: true }); } },
    deleteWorkflowConnection: { label: 'Delete Workflow Connector', group: 'Workflow Editor', key: '', hotkey: false, run: async source => { await deleteWorkflowConnection(source); await refreshWorkflow({ renderEditor: true }); } },
    newLineDraft: { label: 'New Workflow Line Draft', group: 'Workflow Editor', key: 'Alt+N', run: newLineDraft },
    saveLineConfig: { label: 'Save Workflow Line', group: 'Workflow Editor', key: 'Alt+S', run: async () => { if (await saveLineConfig()) await refreshWorkflow(); } },
    createLineConfig: { label: 'Create Workflow Line', group: 'Workflow Editor', key: 'Alt+Shift+S', run: async () => { if (await createLineConfig()) await refreshWorkflow({ renderEditor: true }); } },
    deleteLineConfig: { label: 'Delete Workflow Line', group: 'Workflow Editor', key: 'Alt+Delete', run: async () => { if (await deleteLineConfig()) await refreshWorkflow({ renderEditor: true }); } },
    validateWorkflow: { label: 'Validate Workflow Graph', group: 'Workflow Editor', key: 'Alt+V', run: validateWorkflow },
    createWorkflowTrigger: { label: 'Create Workflow Trigger', group: 'Workflow Editor', key: '', hotkey: false, run: async () => { await createWorkflowTrigger(); await refreshWorkflow({ renderEditor: true }); } },
    deleteWorkflowTrigger: { label: 'Delete Workflow Trigger', group: 'Workflow Editor', key: '', hotkey: false, run: async source => { await deleteWorkflowTrigger(source); await refreshWorkflow({ renderEditor: true }); } },
    fireWorkflowTrigger: { label: 'Fire Workflow Trigger', group: 'Workflow Editor', key: '', hotkey: false, run: async source => { await fireWorkflowTrigger(source); await refreshWorkflow({ renderEditor: true }); } },
    importScriptBlueprint: { label: 'Import Script Blueprint', group: 'Script Import', key: '', hotkey: false, run: async () => { if (await importScriptBlueprint()) await refreshAgentsAndWorkflow({ renderEditor: true }); } },
    bootstrapDataHub: { label: 'Create / Repair Data Hub Folders', group: 'Data Hub', key: '', hotkey: false, run: async () => { await bootstrapDataHub(); await renderIntegrations('Data Hub folders checked.'); } },
    registerLocalHumanDevice: { label: 'Register This PC', group: 'Data Hub', key: '', hotkey: false, run: registerLocalHumanDevice },
    addHumanMobileDevice: { label: 'Add Human Device', group: 'Data Hub', key: '', hotkey: false, run: addHumanMobileDevice },
    createFileSource: { label: 'Add Folder Source', group: 'Data Hub', key: '', hotkey: false, run: createFileSource },
    scanFileSource: { label: 'Scan Folder Source', group: 'Data Hub', key: '', hotkey: false, run: scanFileSource },
    extractFileSource: { label: 'Extract Clean Records', group: 'Data Hub', key: '', hotkey: false, run: extractFileSource },
    createMappingRule: { label: 'Add Mapping Rule', group: 'Data Hub', key: '', hotkey: false, run: createMappingRule },
    approveHumanTask: { label: 'Approve Human Workflow Task', group: 'Data Hub', key: '', hotkey: false, run: approveHumanTask },
    respondHumanTask: { label: 'Respond To Human Workflow Task', group: 'Data Hub', key: '', hotkey: false, run: respondHumanTask },
    saveConnector: { label: 'Save Connector', group: 'Integrations', key: '', hotkey: false, run: saveConnector },
    testConnector: { label: 'Test Connector', group: 'Integrations', key: '', hotkey: false, run: testConnector },
    syncConnector: { label: 'Run Connector Sync', group: 'Integrations', key: '', hotkey: false, run: syncConnector },
    addPromptFiles: { label: 'Prompt Add Files', group: 'Prompt Console', key: 'Ctrl+F', run: addPromptFiles },
    addPromptFolder: { label: 'Prompt Add Folder', group: 'Prompt Console', key: 'Ctrl+Shift+F', run: addPromptFolder },
    addWorkflowLaunchFiles: { label: 'Workflow Prompt Add Files', group: 'Primary Actions', key: '', hotkey: false, run: addWorkflowLaunchFiles },
    addWorkflowLaunchFolder: { label: 'Workflow Prompt Add Folder', group: 'Primary Actions', key: '', hotkey: false, run: addWorkflowLaunchFolder },
    chooseWorkflowLaunchMemory: { label: 'Workflow Choose Memory', group: 'Primary Actions', key: '', hotkey: false, run: chooseWorkflowLaunchMemory },
    clearWorkflowLaunchMemory: { label: 'Workflow Clear Memory', group: 'Primary Actions', key: '', hotkey: false, run: clearWorkflowLaunchMemory },
    openOutputFolder: { label: 'Open Output Folder', group: 'Prompt Console', key: '', hotkey: false, run: openOutputFolder },
    sendWorkflowPrompt: { label: 'Send Prompt To Agent', group: 'Prompt Console', key: 'Ctrl+Enter', run: sendWorkflowPrompt },
    sendOutputToAgent: { label: 'Send Output To Agent', group: 'Prompt Console', key: 'Ctrl+Shift+Enter', run: openAgentPicker },
    openFullPrompt: { label: 'Open Prompt Output Dialog', group: 'Prompt Console', key: '', hotkey: false, run: openFullPrompt },
    closeFullPrompt: { label: 'Close Prompt Output Dialog', group: 'Prompt Console', key: '', hotkey: false, run: closeFullPrompt },
    closeAgentPicker: { label: 'Close Agent Picker', group: 'Prompt Console', key: 'Escape', run: () => { closeAgentPicker(); closeAgentDetails(); closeWorkflowLauncher(); closeSessionKiller(); closeFullPrompt(); } },
    closeWorkflowLauncher: { label: 'Close Workflow Launcher', group: 'Primary Actions', key: '', hotkey: false, run: closeWorkflowLauncher },
    closeSessionKiller: { label: 'Close Session Killer', group: 'Primary Actions', key: '', hotkey: false, run: closeSessionKiller },
    killSelectedSession: { label: 'Kill Selected Session', group: 'Primary Actions', key: '', hotkey: false, run: killSelectedSession },
    startWorkflowLaunch: { label: 'Start Workflow Launch', group: 'Primary Actions', key: '', hotkey: false, run: startWorkflowLaunch },
    loadSessionDetail: { label: 'Load Session Detail', group: 'Runs', key: 'Alt+Enter', run: source => loadSessionDetail(source?.dataset.sessionId || '') },
    openRunSession: { label: 'Open Run Conversation', group: 'Runs', key: '', hotkey: false, run: openRunSession },
    windowMinimize: { label: 'Titlebar Minimize', group: 'Window', key: 'Alt+1', run: () => stub('Minimize') },
    windowMaximize: { label: 'Titlebar Maximize', group: 'Window', key: 'Alt+2', run: () => stub('Maximize') },
    windowClose: { label: 'Titlebar Close / Exit Notice', group: 'Window', key: 'Alt+3', run: () => alert('Close the browser tab or stop the server from PowerShell.') }
  });
}

function bindEvents() {
  document.addEventListener('click', event => {
    const workflowAgentChoice = event.target.closest('.workflow-launch-agent');
    if (workflowAgentChoice) { selectWorkflowLaunchAgent(workflowAgentChoice); return; }
    const agentChoice = event.target.closest('.agent-choice');
    if (agentChoice) { sendOutputToAgent(agentChoice.dataset.agentName); return; }
    if (event.target.id === 'agentPickerBackdrop') { closeAgentPicker(); return; }
    if (event.target.id === 'workflowLaunchBackdrop') { closeWorkflowLauncher(); return; }
    if (event.target.id === 'sessionKillBackdrop') { closeSessionKiller(); return; }
    if (event.target.id === 'agentDetailBackdrop') { closeAgentDetails(); return; }
    if (event.target.id === 'fullPromptBackdrop') { closeFullPrompt(); return; }
    const element = event.target.closest('[data-action]');
    if (!element) return;
    runAction(element.dataset.action, element);
  });
  document.addEventListener('change', event => {
    if (event.target.id === 'agentEditorSelect') { fillAgentEditor(event.target.value); return; }
    if (event.target.id === 'agentProvider' || event.target.id === 'agentModel') { syncModelCatalog(); return; }
    if (event.target.matches('.optional-param')) { syncAgentOptionalDisplays(); syncWorkflowOptionalDisplays(); return; }
    if (event.target.matches('.tool-check')) { syncToolPicker(); return; }
    if (event.target.id === 'workflowSelect') { setSelectedWorkflow(event.target.value); refreshWorkflow({ renderEditor: true }); return; }
    if (event.target.id === 'workflowLaunchSelect') { selectWorkflowForLaunch(event.target.value); return; }
    if (event.target.id === 'lineEditorSelect') { fillLineEditor(event.target.value); return; }
    if (event.target.id === 'lineRuleOperator') { syncLineRuleControls(); return; }
    if (event.target.id === 'scriptImportFile') { handleScriptImportFile(event.target); return; }
    if (event.target.id === 'workflowLaunchFileInput' || event.target.id === 'workflowLaunchFolderInput') { handleWorkflowLaunchAttachmentInput(event.target); return; }
    if (event.target.id === 'workflowLaunchMemoryInput') { handleWorkflowLaunchMemoryInput(event.target); return; }
    if (event.target.matches('.workflow-memory-check')) { toggleWorkflowLaunchMemoryField(event.target); return; }
    if (event.target.matches('.hidden-file-input')) handlePromptAttachmentInput(event.target);
  });
  document.addEventListener('input', event => {
    if (event.target.matches('.optional-param')) { syncAgentOptionalDisplays(); syncWorkflowOptionalDisplays(); }
  });
  window.addEventListener('resize', () => {
    drawWorkflowLines('workflowCanvas');
    drawWorkflowLines('workflowCanvasLarge');
  });
}

function initClock() {
  const tick = () => setText('sysTime', new Date().toLocaleString());
  tick();
  setInterval(tick, 1000);
}

function boot() {
  disableFullControlMode();
  registerDashboardActions();
  initTabs(tab => {
    if (tab === 'workflows') setTimeout(() => drawWorkflowLines('workflowCanvasLarge'), 40);
    if (tab === 'data-hub') renderDataHub();
    if (tab === 'integrations') renderIntegrations();
    if (tab === 'script-import') renderScriptImport();
  });
  bindEvents();
  initHotkeys();
  initClock();
  initFootbmacMovementPrompt();
  refreshAll({ renderEditor: true });
  setInterval(refreshRuns, 4000);
}

boot();
