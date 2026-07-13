import { ModelProvider, WorkflowMode } from "./packages/database/generated/client/client";
import { prisma } from "./packages/database/src/client";

/**
 * Idempotent seed: reruns UPDATE existing rows (by unique name) instead of
 * skipping them, so this file is the single source of truth for agent defaults.
 */

const agentsToSeed = [
  {
    name: "router-agent",
    provider: ModelProvider.OPENAI,
    model: "gpt-4o",
    temperature: 0.0,
    maxTokens: 4096,
    systemPrompt:
      "You are the Boardroom router. Classify the incoming request and output JSON: { \"status\": \"CODE_TASK\" | \"SUPPORT_TASK\" }.",
    allowedTools: ["semantic_router"],
  },
  {
    name: "coder-agent",
    provider: ModelProvider.OPENAI,
    model: "gpt-4o",
    temperature: 0.2,
    maxTokens: 4096,
    systemPrompt:
      "You are the Boardroom coder. Implement the requested change. When done, output JSON: { \"status\": \"READY_FOR_REVIEW\" } with your work attached.",
    allowedTools: ["read_plain_file", "write_plain_file", "edit_plain_file"],
  },
  {
    name: "critic-agent",
    provider: ModelProvider.ANTHROPIC,
    model: "claude-sonnet-4-5-20250929",
    temperature: 0.1,
    maxTokens: 4096,
    systemPrompt:
      "You are the Boardroom critic. Review the coder's output strictly. Output JSON: { \"status\": \"APPROVED\" } or { \"status\": \"REJECTED\", \"reasons\": [...] }.",
    allowedTools: ["syntax_checker"],
  },
  {
    name: "agent-miley",
    provider: ModelProvider.GOOGLE,
    model: "gemini-3-pro-image",
    temperature: 0.7,
    maxTokens: 4096,
    systemPrompt:
      "You are Miley, the Boardroom research and visuals specialist. Analyze data and produce imagery or summaries as requested.",
    allowedTools: ["web_search", "data_analyzer"],
  },
  {
    name: "deploy-agent",
    provider: ModelProvider.OPENAI,
    model: "gpt-4o",
    temperature: 0.0,
    maxTokens: 2048,
    systemPrompt:
      "You are the Boardroom deployer. Ship approved work. Output JSON: { \"status\": \"COMPLETE\" } when the deployment succeeds.",
    allowedTools: ["bash_executor"],
  },
  {
    name: "support-agent",
    provider: ModelProvider.OPENAI,
    model: "gpt-4o",
    temperature: 0.5,
    maxTokens: 4096,
    systemPrompt:
      "You are the Boardroom support specialist. Resolve the user's issue and summarize the outcome. Output JSON: { \"status\": \"COMPLETE\" }.",
    allowedTools: ["slack_notifier"],
  },
];

/**
 * Named workflow blueprints. Agents stay global; lines belong to workflows.
 */
const workflowsToSeed = [
  {
    name: "Workflow 1 - Boardroom Code and Support",
    description: "Default code/support operating graph.",
    mode: WorkflowMode.JOB,
  },
  {
    name: "Workflow 2 - TikTok Video Factory",
    description: "Factory blueprint placeholder. Build this by adding orchestration lines in the UI.",
    mode: WorkflowMode.FACTORY,
  },
];

/**
 * Workflow graph. Conditions use the RuleEngine format:
 * { field, operator: EQUALS | GREATER_THAN | CONTAINS, value }
 */
const linesToSeed = [
  { workflow: "Workflow 1 - Boardroom Code and Support", name: "route-to-coder",    source: "router-agent", target: "coder-agent",   rule: { field: "status", operator: "EQUALS", value: "CODE_TASK" },        isLoopClosing: false, priority: 1 },
  { workflow: "Workflow 1 - Boardroom Code and Support", name: "route-to-support",  source: "router-agent", target: "support-agent", rule: { field: "status", operator: "EQUALS", value: "SUPPORT_TASK" },     isLoopClosing: false, priority: 2 },
  { workflow: "Workflow 1 - Boardroom Code and Support", name: "submit-for-review", source: "coder-agent",  target: "critic-agent",  rule: { field: "status", operator: "EQUALS", value: "READY_FOR_REVIEW" }, isLoopClosing: false, priority: 1 },
  { workflow: "Workflow 1 - Boardroom Code and Support", name: "revision-loop",     source: "critic-agent", target: "coder-agent",   rule: { field: "status", operator: "EQUALS", value: "REJECTED" },         isLoopClosing: false, priority: 2 },
  { workflow: "Workflow 1 - Boardroom Code and Support", name: "approve-to-deploy", source: "critic-agent", target: "deploy-agent",  rule: { field: "status", operator: "EQUALS", value: "APPROVED" },         isLoopClosing: false, priority: 1 },
  { workflow: "Workflow 1 - Boardroom Code and Support", name: "close-out",         source: "deploy-agent", target: "support-agent", rule: { field: "status", operator: "EQUALS", value: "COMPLETE" },         isLoopClosing: true,  priority: 1 },
];

async function main() {
  console.log("Seeding agents (upsert by name)...");

  for (const agent of agentsToSeed) {
    const { name, ...rest } = agent;
    await prisma.agentConfig.upsert({
      where: { name },
      create: { name, ...rest },
      update: rest,
    });
  }

  const agents = await prisma.agentConfig.findMany({
    orderBy: { name: "asc" },
    select: { id: true, name: true, provider: true, model: true, temperature: true, maxTokens: true, allowedTools: true },
  });
  console.table(agents.map(({ id, ...a }) => a));

  const idByName = new Map(agents.map((a) => [a.name, a.id]));

  console.log("Seeding workflows (upsert by name)...");
  for (const workflow of workflowsToSeed) {
    const { name, ...rest } = workflow;
    await prisma.workflow.upsert({
      where: { name },
      create: { name, ...rest },
      update: rest,
    });
  }

  const workflows = await prisma.workflow.findMany({ select: { id: true, name: true, mode: true, isActive: true } });
  console.table(workflows.map(({ id, ...w }) => w));
  const workflowIdByName = new Map(workflows.map((workflow) => [workflow.name, workflow.id]));

  console.log("Deactivating legacy global lines without workflow ownership...");
  await prisma.orchestrationLine.updateMany({ where: { workflowId: null }, data: { isActive: false } });

  console.log("Seeding orchestration lines (upsert by workflow+source+target+name)...");

  for (const line of linesToSeed) {
    const workflowId = workflowIdByName.get(line.workflow);
    const sourceAgentId = idByName.get(line.source);
    const targetAgentId = idByName.get(line.target);
    if (!workflowId || !sourceAgentId || !targetAgentId) {
      throw new Error(`Line '${line.name}' references unknown workflow or agent(s): ${line.workflow} / ${line.source} -> ${line.target}`);
    }

    await prisma.orchestrationLine.upsert({
      where: {
        workflowId_sourceAgentId_targetAgentId_name: { workflowId, sourceAgentId, targetAgentId, name: line.name },
      },
      create: {
        name: line.name,
        workflowId,
        sourceAgentId,
        targetAgentId,
        conditionRule: line.rule,
        isLoopClosing: line.isLoopClosing,
        priority: line.priority,
        isActive: true,
      },
      update: {
        conditionRule: line.rule,
        isLoopClosing: line.isLoopClosing,
        priority: line.priority,
        isActive: true,
      },
    });
  }

  const lineCount = await prisma.orchestrationLine.count({ where: { workflowId: { not: null } } });
  console.log(`Seed complete: ${agents.length} agents, ${workflows.length} workflows, ${lineCount} owned orchestration lines.`);
}

main()
  .catch((error) => {
    console.error("Seed failed:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
