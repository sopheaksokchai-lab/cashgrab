import { MultiAgentOrchestrator } from './runtime';
import { prisma, ExecutionEventType } from '@repo/database';
import { requestSessionCancellation } from './signals';



// 🧠 This single class inherits everything and houses ALL your admin actions
export class GodModeOrchestrator extends MultiAgentOrchestrator {

  /**
   * ⚡ OVERRIDE ONE: Bypasses the database workflow lines completely.
   */
  public override async executeAgentHop(fromAgentId: string, toAgentId: string, transitionData: any): Promise<any> {

    // ZERO VALIDATION: We do not touch prisma.orchestrationLine here.
    // The transaction is forced directly into the ledger.
    await prisma.centralDataLedger.create({
      data: {
        sessionId: this.sessionId,
        agentId: fromAgentId,
        eventType: ExecutionEventType.AGENT_HOP,
        isOverride: true,
        inputPayload: { description: `⚡ INTERCEPT: God Mode Manual Bypass Command.` } as any,
        outputPayload: transitionData as any,
      },
    });

    return transitionData;
  }

  /**
   * 🛑 OVERRIDE TWO: The Kill Switch.
   * Invoked from your separate Control Centre lane to drop hanging requests.
   */
  public async cancelActiveSession(): Promise<boolean> {
    return requestSessionCancellation(this.sessionId);
  }
}
