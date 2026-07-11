export const AVATAR_COLORS = ["#f4d03f", "#5dade2", "#e59866", "#82e0aa", "#c39bd3", "#f1948a", "#76d7c4"];
export const TAB_ORDER = ["overview", "agents", "workflows", "runs", "reports", "data-hub", "integrations", "script-import", "settings", "help", "exit"];
export const state = {
  agents: [],
  humanAgents: [],
  workflows: [],
  selectedWorkflowId: "",
  workflowGraph: { model: "legacy-lines", nodes: [], connections: [], lines: [] },
  workflowLines: [],
  providerAccounts: [],
  appSettings: {},
  localModels: [],
  workflowTriggers: [],
  tools: [],
  factoryStatus: null,
  lastRuns: [],
  scriptImport: { fileName: "", script: null },
  currentTab: "overview",
  hotkeys: {},
  capturingAction: null,
  godMode: false
};
