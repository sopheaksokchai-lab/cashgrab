import { colorFor, esc, initials, prettyName } from "../core/dom.js";
export function agentCard(agent) {
  return '<div class="agentcard bevel-out"><div class="cardname">' + esc(prettyName(agent.name)) + '</div><div class="cardbody"><div class="avatar bevel-in" style="background:' + colorFor(agent.name) + '">' + esc(initials(agent.name)) + '</div><div class="cardmeta"><b>Provider:</b> ' + esc(agent.provider) + '<br><b>Model:</b> ' + esc(agent.model) + '<br><b>Temp:</b> ' + esc(agent.temperature) + '<br><b>Status:</b> <span class="st-' + esc(agent.status) + '">' + esc(agent.status) + '</span></div></div><button class="cardbtn" data-action="agentDetails" data-agent="' + esc(agent.name) + '">View Details</button></div>';
}
export function agentCards(agents, options = {}) {
  const visibleAgents = options.limit ? agents.slice(0, options.limit) : agents;
  return visibleAgents.map(agentCard).join('') || '<em style="padding:8px;color:#8a8a8a">No agents loaded.</em>';
}
