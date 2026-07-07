import { renderAgentCards } from "./agents.js";
import { renderWorkflowCanvases } from "./workflows.js";
import { renderRuns } from "./runs.js";
export function renderOverview() { renderAgentCards('agentCards'); renderWorkflowCanvases(); renderRuns('runsBody'); }
