import { MultiAgentOrchestrator } from '../orchestration/runtime';

/**
 * THE BASE AGENT BLUEPRINT
 * This abstract class establishes the absolute minimum structural rules 
 * that every individual agent in your monorepo must implement.
 */
export abstract class BaseAgent {
  // Every agent file MUST hardcode its own unique string identifier
  public abstract readonly agentId: string;

  protected orchestrator: MultiAgentOrchestrator;

  /**
   * Every agent requires access to the central orchestration toll booth to run tasks.
   * @param orchestrator An instance of the active MultiAgentOrchestrator session.
   */
  constructor(orchestrator: MultiAgentOrchestrator) {
    this.orchestrator = orchestrator;
  }

  /**
   * THE MANDATORY EXECUTION MOTOR
   * Every agent you build must use this exact method name to kick off its logic loop.
   * 
   * @param sessionId The tracking string for the current active user conversation.
   * @param dynamicTaskContext Optional data, parameters, or instructions passed to the agent turn.
   */
  public abstract execute(sessionId: string, dynamicTaskContext?: any): Promise<any>;
}
