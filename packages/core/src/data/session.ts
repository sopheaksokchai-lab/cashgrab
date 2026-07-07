import { prisma, ExecutionEventType } from '@repo/database';

// Standard interface matching OpenAI's required chat message layout
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
}

/**
 * THE DATA ACCUMULATOR
 * Reconstructs a clean, linear conversation history from raw database ledger events.
 * 
 * @param sessionId The tracking string for the current active user pipeline.
 * @returns A promise that resolves to an array of formatted chat messages.
 */
export async function accumulateSessionHistory(sessionId: string): Promise<ChatMessage[]> {
  if (!sessionId) {
    throw new Error("Cannot accumulate history without a valid sessionId.");
  }

  // 1. DYNAMIC FETCH: Pull all ledger logs for this session ordered by time
  const ledgerEntries = await prisma.centralDataLedger.findMany({
    where: { sessionId },
    orderBy: { timestamp: 'asc' }, // Ensures chronological order
  });

  const messageHistory: ChatMessage[] = [];

  // 2. THE RECONSTRUCTION LOOP: Iterate through your ledger logs
  for (const entry of ledgerEntries) {
    
    // CASE A: If the log is an LLM response, it represents the Agent's output text
    if (entry.eventType === ExecutionEventType.LLM_GENERATION) {
      const payload = entry.outputPayload as any;
      
      if (payload && payload.content) {
        messageHistory.push({
          role: 'assistant',
          content: payload.content,
          name: entry.agentId // Identifies exactly which agent said this
        });
      }
    }

    // CASE B: If the log is a standard Hop or Override, check the input data payload
    // This allows us to catch user inputs or manual dashboard injections in flight
    if (entry.eventType === ExecutionEventType.AGENT_HOP) {
      const input = entry.inputPayload as any;
      const output = entry.outputPayload as any;

      // If this hop came directly from a user message injection, grab it
      if (input && input.userMessage) {
        messageHistory.push({
          role: 'user',
          content: input.userMessage
        });
      }
    }
    
    // (Optional Tool outputs can be formatted and appended here in the future)
  }

  return messageHistory;
}
