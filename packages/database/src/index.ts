// @repo/database — single entry point for the rest of the monorepo.
// Always import prisma from here; never instantiate PrismaClient elsewhere.
export { prisma } from "./client";
export {
  PrismaClient,
  Prisma,
  ModelProvider,
  WorkflowMode,
  ExecutionEventType,
} from "../generated/client/client";
export type {
  AgentConfig,
  Workflow,
  OrchestrationLine,
  CentralDataLedger,
} from "../generated/client/client";
