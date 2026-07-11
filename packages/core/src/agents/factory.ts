import { prisma } from '@repo/database';
import { MultiAgentOrchestrator, AgentProfile } from '../orchestration/runtime';

export class AgentFactory {
  private orchestrator: MultiAgentOrchestrator;

  /**
   * The factory requires an active orchestrator instance so it can pass
   * the logging toll booth to any agent it builds.
   */
  constructor(orchestrator: MultiAgentOrchestrator) {
    this.orchestrator = orchestrator;
  }

  /**
   * THE DYNAMIC HYDRATOR
   * Fetches an agent's configuration from the database and returns the
   * runtime AgentProfile consumed by MultiAgentOrchestrator.
   *
   * @param agentName The unique name of the agent to fetch (e.g., "agent-miley", "coder-agent")
   */
  public async createAgentContext(agentName: string): Promise<AgentProfile> {
    if (!agentName) {
      throw new Error("Cannot factory-build an agent without a valid agentName identification string.");
    }

    const dbConfig = await prisma.agentConfig.findUnique({
      where: { name: agentName },
      include: { providerAccount: true },
    });

    if (!dbConfig) {
      throw new Error(
        `Configuration Error: Agent profile '${agentName}' was not found inside the PostgreSQL AgentConfig table. Please seed the database row.`
      );
    }

    return this.toProfile(dbConfig);
  }

  /**
   * Same hydration, but by primary key — used by the WorkflowRunner, since
   * orchestration lines reference agents by id, not name.
   */
  public async createAgentContextById(agentId: string): Promise<AgentProfile> {
    const dbConfig = await prisma.agentConfig.findUnique({
      where: { id: agentId },
      include: { providerAccount: true },
    });

    if (!dbConfig) {
      throw new Error(
        `Configuration Error: Agent id '${agentId}' was not found inside the PostgreSQL AgentConfig table.`
      );
    }

    return this.toProfile(dbConfig);
  }

  private toProfile(dbConfig: {
    id: string;
    name: string;
    provider: AgentProfile["provider"];
    providerAccountId?: string | null;
    providerAccount?: AgentProfile["providerAccount"];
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
    systemPrompt: string;
    allowedTools: string[];
  }): AgentProfile {
    return {
      id: dbConfig.id,
      name: dbConfig.name,
      provider: dbConfig.provider,
      providerAccountId: dbConfig.providerAccountId,
      providerAccount: dbConfig.providerAccount ?? null,
      model: dbConfig.model,
      temperature: dbConfig.temperature,
      topP: dbConfig.topP,
      frequencyPenalty: dbConfig.frequencyPenalty,
      presencePenalty: dbConfig.presencePenalty,
      logitBias: dbConfig.logitBias,
      seed: dbConfig.seed,
      maxTokens: dbConfig.maxTokens,
      maxCompletionTokens: dbConfig.maxCompletionTokens,
      stopSequences: dbConfig.stopSequences ?? [],
      choiceCount: dbConfig.choiceCount,
      responseFormat: dbConfig.responseFormat,
      modalities: dbConfig.modalities ?? [],
      audio: dbConfig.audio,
      stream: dbConfig.stream,
      streamOptions: dbConfig.streamOptions,
      logprobs: dbConfig.logprobs,
      topLogprobs: dbConfig.topLogprobs,
      toolChoice: dbConfig.toolChoice,
      parallelToolCalls: dbConfig.parallelToolCalls,
      reasoningEffort: dbConfig.reasoningEffort,
      store: dbConfig.store,
      metadata: dbConfig.metadata,
      user: dbConfig.user,
      serviceTier: dbConfig.serviceTier,
      contextMode: dbConfig.contextMode,
      contextMaxMessages: dbConfig.contextMaxMessages,
      contextMaxWords: dbConfig.contextMaxWords,
      systemInstruction: dbConfig.systemPrompt,
      allowedTools: dbConfig.allowedTools,
    };
  }
}
