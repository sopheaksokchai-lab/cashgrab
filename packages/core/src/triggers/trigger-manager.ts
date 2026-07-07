import { prisma } from "@repo/database";

export async function entryAgentNameForTrigger(trigger: any) {
  if (trigger.entryAgentId) {
    const agent = await prisma.agentConfig.findUnique({ where: { id: trigger.entryAgentId } });
    if (agent?.name) return agent.name;
  }

  const line = await prisma.orchestrationLine.findFirst({
    where: { workflowId: trigger.workflowId, isActive: true },
    include: { sourceAgent: true },
    orderBy: { priority: "asc" },
  });
  return line?.sourceAgent?.name || "router-agent";
}

export async function workflowTriggerById(id: string) {
  return (prisma as any).workflowTrigger.findUnique({
    where: { id },
    include: { workflow: true },
  });
}
