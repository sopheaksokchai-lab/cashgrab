// @repo/database — single entry point for the rest of the monorepo.
// Always import prisma from here; never instantiate PrismaClient elsewhere.
export { prisma, getFootbMacPrisma } from "./client";
export {
  PrismaClient,
  Prisma,
  ModelProvider,
  WorkflowMode,
  ExecutionEventType,
  WorkflowNodeType,
} from "../generated/client/client";
export type {
  AgentConfig,
  Workflow,
  WorkflowNode,
  WorkflowConnection,
  WorkflowNodeTask,
  OrchestrationLine,
  CentralDataLedger,
} from "../generated/client/client";
