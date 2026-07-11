import { prisma, ExecutionEventType, ModelProvider } from "@repo/database";
import { activeExecutionSignals, assertSessionNotCancelled } from "./signals";
import { RuleEngine } from "./rule-engine";
import { LineManager, StepResult, WorkflowEdge } from "./line-manager";
import { logSessionEvent, writeLlmExchangeLog } from "../logging/file-logger";
import { governedLlmResponse } from "../traffic/llm-governor";
import { acquireRuntimeLease, releaseRuntimeLease } from "./runtime-lease";
import type { OrchestrationPayload } from "./rule-engine";

/**
 * The runtime profile of an agent, hydrated from the AgentConfig table
 * (see AgentFactory.createAgentContext). Nothing here is hardcoded.
 */
export interface AgentProfile {
  id: string;
  name?: string;
  provider: ModelProvider;
  providerAccountId?: string | null;
  providerAccount?: {
    id: string;
    label: string;
    provider: ModelProvider;
    envKeyName: string;
    baseUrl?: string | null;
  } | null;
  model: string;
  temperature: number;
  topP?: number | null;
  frequencyPenalty?: number | null;
  presencePenalty?: number | null;
  logitBias?: any;
  seed?: number | null;
  maxTokens?: number | null;
  maxCompletionTokens?: number | null;
  stopSequences?: string[];
  choiceCount?: number | null;
  responseFormat?: any;
  modalities?: string[];
  audio?: any;
  stream?: boolean | null;
  streamOptions?: any;
  logprobs?: boolean | null;
  topLogprobs?: number | null;
  toolChoice?: any;
  parallelToolCalls?: boolean | null;
  reasoningEffort?: string | null;
  store?: boolean | null;
  metadata?: any;
  user?: string | null;
  serviceTier?: string | null;
  contextMode?: string | null;
  contextMaxMessages?: number | null;
  contextMaxWords?: number | null;
  systemInstruction: string;
  allowedTools: string[];
}

export class MultiAgentOrchestrator {
  protected sessionId: string;

  constructor(sessionId: string) {
    if (!sessionId) {
      throw new Error("Cannot initialize MultiAgentOrchestrator without a valid sessionId.");
    }
    this.sessionId = sessionId;
  }

  /**
   * FORCE ENGINE 1: Runs one LLM turn for an agent and logs it to the ledger.
   * Provider, model, temperature, max tokens, and system prompt all come from
   * the agent's database configuration — change the DB row, change the behavior.
   * The provider dispatch (OpenAI / Anthropic / Google) lives in providers.ts;
   * every response is normalized so downstream code is vendor-agnostic.
   */
  public async executeAgentLlmTurn(agent: AgentProfile, conversationHistory: any[], meta: any = {}) {
    const controller = new AbortController();
    activeExecutionSignals.set(this.sessionId, controller);
    let leaseId: string | null = null;

    try {
      assertSessionNotCancelled(this.sessionId);
      const lease = await acquireRuntimeLease({
        agentId: agent.id,
        sessionId: this.sessionId,
        workflowId: meta.workflowId ?? null,
        taskId: meta.taskId ?? null,
        runMode: meta.runMode ?? "workflow",
        priority: meta.priority ?? 50,
      });
      leaseId = lease.id;

      const contextWithSystemPrompt = [
        { role: "system", content: agent.systemInstruction },
        ...conversationHistory,
      ];

      const result = await governedLlmResponse(
        {
          provider: agent.provider,
          model: agent.model,
          temperature: agent.temperature,
          maxTokens: agent.maxTokens,
          maxCompletionTokens: agent.maxCompletionTokens,
          topP: agent.topP,
          frequencyPenalty: agent.frequencyPenalty,
          presencePenalty: agent.presencePenalty,
          logitBias: agent.logitBias,
          seed: agent.seed,
          stopSequences: agent.stopSequences,
          choiceCount: agent.choiceCount,
          responseFormat: agent.responseFormat,
          modalities: agent.modalities,
          audio: agent.audio,
          stream: agent.stream,
          streamOptions: agent.streamOptions,
          logprobs: agent.logprobs,
          topLogprobs: agent.topLogprobs,
          toolChoice: agent.toolChoice,
          parallelToolCalls: agent.parallelToolCalls,
          reasoningEffort: agent.reasoningEffort,
          store: agent.store,
          metadata: agent.metadata,
          user: agent.user,
          serviceTier: agent.serviceTier,
          contextMode: agent.contextMode,
          contextMaxMessages: agent.contextMaxMessages,
          contextMaxWords: agent.contextMaxWords,
          systemInstruction: agent.systemInstruction,
          messages: conversationHistory,
          allowedTools: agent.allowedTools,
          toolContext: {
            sessionId: this.sessionId,
            agentId: agent.id,
            workflowId: meta.workflowId ?? null,
            lineId: meta.lineId ?? null,
            taskId: meta.taskId ?? null,
            branchKey: meta.branchKey ?? null,
          },
          signal: controller.signal,
          logProviderEvent: async (kind, payload) => {
            try {
              await writeLlmExchangeLog(this.sessionId, kind, {
                ...payload,
                toolConfig: {
                  allowedTools: agent.allowedTools,
                  toolChoice: agent.toolChoice ?? null,
                  parallelToolCalls: agent.parallelToolCalls ?? null,
                },
                contextMemory: {
                  mode: agent.contextMode ?? null,
                  maxMessages: agent.contextMaxMessages ?? null,
                  maxWords: agent.contextMaxWords ?? null,
                  sentMessages: Array.isArray(conversationHistory) ? conversationHistory.length : null,
                },
                agentId: agent.id,
                workflowId: meta.workflowId ?? null,
                lineId: meta.lineId ?? null,
                taskId: meta.taskId ?? null,
                branchKey: meta.branchKey ?? null,
              });
            } catch (logError: any) {
              await logSessionEvent(this.sessionId, "LLM_EXCHANGE_LOG_FAILED", {
                agentId: agent.id,
                provider: agent.provider,
                model: agent.model,
                error: logError?.message ?? String(logError),
              });
            }
          },
        },
        {
          sessionId: this.sessionId,
          workflowId: meta.workflowId ?? null,
          lineId: meta.lineId ?? null,
          taskId: meta.taskId ?? null,
          branchKey: meta.branchKey ?? null,
          agentId: agent.id,
          providerAccountId: agent.providerAccountId ?? agent.providerAccount?.id ?? null,
          priority: meta.priority ?? 50,
        }
      );

      const outputPayload = { role: result.role, content: result.content };

      await prisma.centralDataLedger.create({
        data: {
          sessionId: this.sessionId,
          workflowId: meta.workflowId ?? null,
          lineId: meta.lineId ?? null,
          taskId: meta.taskId ?? null,
          branchKey: meta.branchKey ?? null,
          agentId: agent.id,
          eventType: ExecutionEventType.LLM_GENERATION,
          inputPayload: contextWithSystemPrompt as any,
          outputPayload: outputPayload as any,
          modelName: result.modelName,
          promptTokens: result.promptTokens,
          compTokens: result.completionTokens,
          totalTokens: result.totalTokens,
        },
      });

      await logSessionEvent(this.sessionId, "LLM_GENERATION", {
        agentId: agent.id,
        provider: agent.provider,
        modelName: result.modelName,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        totalTokens: result.totalTokens,
        contentPreview: result.content,
      });

      return outputPayload;
    } catch (error: any) {
      if (
        error.name === "AbortError" ||
        error.name === "APIUserAbortError" ||
        error.message === "EXECUTION_ABORTED_BY_ADMIN" ||
        error.message?.includes("aborted") ||
        controller.signal.aborted
      ) {
        console.log(`[SYSTEM] Session ${this.sessionId} was forcefully killed by God Mode.`);

        await prisma.centralDataLedger.create({
          data: {
            sessionId: this.sessionId,
            agentId: agent.id,
            eventType: ExecutionEventType.LLM_GENERATION,
            inputPayload: { status: "KILLED_BY_ADMIN" } as any,
            outputPayload: { message: "Execution forcefully aborted via Command Centre." } as any,
          },
        });
        await logSessionEvent(this.sessionId, "LLM_ABORTED_BY_ADMIN", { agentId: agent.id });

        throw new Error("EXECUTION_ABORTED_BY_ADMIN");
      }
      throw error;
    } finally {
      await releaseRuntimeLease(leaseId);
      activeExecutionSignals.delete(this.sessionId);
    }
  }

  /**
   * FORCE ENGINE 2: Validated agent-to-agent handover.
   * A hop is only legal when an active OrchestrationLine exists from source
   * to target AND the line's conditionRule matches the transition payload
   * (evaluated by the RuleEngine).
   *
   * Payload convention: if the transition carries a user message, put it in
   * `transitionData.userMessage` — session history reconstruction depends on it.
   */
  public async executeAgentHop(
    fromAgentId: string,
    toAgentId: string,
    transitionData: OrchestrationPayload,
    workflowId?: string
  ): Promise<any> {
    const candidateLines = await prisma.orchestrationLine.findMany({
      where: {
        sourceAgentId: fromAgentId,
        targetAgentId: toAgentId,
        isActive: true,
        ...(workflowId ? { workflowId } : {}),
      },
      orderBy: { priority: "asc" },
    });

    if (candidateLines.length === 0) {
      throw new Error(
        `Workflow Violation: No active orchestration line exists from ${fromAgentId} to ${toAgentId}.`
      );
    }

    const matchedLine = candidateLines.find((line) =>
      RuleEngine.evaluate(transitionData, line.conditionRule)
    );

    if (!matchedLine) {
      throw new Error(
        `Workflow Violation: Line(s) from ${fromAgentId} to ${toAgentId} exist, but the transition payload does not satisfy any conditionRule.`
      );
    }

    await prisma.centralDataLedger.create({
      data: {
        sessionId: this.sessionId,
        workflowId: matchedLine.workflowId ?? workflowId ?? null,
        lineId: matchedLine.id,
        taskId: (transitionData as any)?.taskId ?? null,
        branchKey: (transitionData as any)?.branchKey ?? null,
        agentId: fromAgentId,
        eventType: ExecutionEventType.AGENT_HOP,
        inputPayload: {
          description: `Handover transaction from ${fromAgentId} to ${toAgentId}`,
          lineId: matchedLine.id,
          lineName: matchedLine.name,
          workflowId: matchedLine.workflowId ?? workflowId ?? null,
          taskId: (transitionData as any)?.taskId ?? null,
          branchKey: (transitionData as any)?.branchKey ?? null,
          userMessage: (transitionData as any)?.userMessage ?? null,
        } as any,
        outputPayload: transitionData as any,
      },
    });

    await logSessionEvent(this.sessionId, "AGENT_HOP", {
      fromAgentId,
      toAgentId,
      lineId: matchedLine.id,
      lineName: matchedLine.name,
      workflowId: matchedLine.workflowId ?? workflowId ?? null,
      taskId: (transitionData as any)?.taskId ?? null,
      branchKey: (transitionData as any)?.branchKey ?? null,
      status: transitionData?.status,
    });

    return transitionData;
  }

  /**
   * ROUTING RESOLVER: Given the current agent's output payload, asks the
   * LineManager which agent (if any) should run next. Use this to drive an
   * automated workflow loop without hardcoding the graph.
   */
  public async resolveNextAgent(
    currentAgentId: string,
    payload: OrchestrationPayload,
    workflowId?: string
  ): Promise<StepResult> {
    const activeLines = await prisma.orchestrationLine.findMany({
      where: { sourceAgentId: currentAgentId, isActive: true, ...(workflowId ? { workflowId } : {}) },
      orderBy: { priority: "asc" },
    });

    const edges: WorkflowEdge[] = activeLines.map((line) => ({
      id: line.id,
      name: (line as any).name,
      sourceAgentId: line.sourceAgentId,
      targetAgentId: line.targetAgentId,
      conditionRule: line.conditionRule,
      isLoopClosing: line.isLoopClosing,
      priority: (line as any).priority,
      lineType: (line as any).lineType,
      payloadMode: (line as any).payloadMode,
      payloadSelector: (line as any).payloadSelector,
      payloadTemplate: (line as any).payloadTemplate,
      splitGroup: (line as any).splitGroup,
      mergeGroup: (line as any).mergeGroup,
      mergeStrategy: (line as any).mergeStrategy,
      requiredCount: (line as any).requiredCount,
      retryLimit: (line as any).retryLimit,
      retryPrompt: (line as any).retryPrompt,
      humanAssigneeId: (line as any).humanAssigneeId,
      humanInstructions: (line as any).humanInstructions,
      fallbackOrder: (line as any).fallbackOrder,
      artifactOperation: (line as any).artifactOperation,
      artifactInputType: (line as any).artifactInputType,
      artifactSchema: (line as any).artifactSchema,
      artifactOutputFormats: (line as any).artifactOutputFormats,
      artifactDedupeKeys: (line as any).artifactDedupeKeys,
      artifactFileName: (line as any).artifactFileName,
    }));

    return LineManager.resolveNextStep(currentAgentId, payload, edges);
  }

  /**
   * FORCE ENGINE 3: Wraps a tool invocation so every execution boundary is logged.
   */
  public async executeAgentTool(
    agentId: string,
    toolName: string,
    toolActionFn: () => Promise<any> | any
  ) {
    let result: any;

    try {
      result = await toolActionFn();
    } catch (err: any) {
      result = { error: err.message, success: false };
    }

    await prisma.centralDataLedger.create({
      data: {
        sessionId: this.sessionId,
        agentId: agentId,
        eventType: ExecutionEventType.TOOL_EXECUTION,
        inputPayload: { invokedTool: toolName } as any,
        outputPayload: result as any,
      },
    });

    await logSessionEvent(this.sessionId, "TOOL_EXECUTION", { agentId, toolName, result });

    return result;
  }
}
