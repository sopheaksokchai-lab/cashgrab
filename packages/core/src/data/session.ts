import { prisma, ExecutionEventType } from '@repo/database';

// Standard interface matching OpenAI's required chat message layout
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
}

export interface ContextMemoryOptions {
  contextMode?: string | null;
  contextMaxMessages?: number | null;
  contextMaxWords?: number | null;
}

function wordCount(text: string): number {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function truncateToLastWords(text: string, maxWords: number): string {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  return words.length <= maxWords ? text : words.slice(words.length - maxWords).join(" ");
}

function providerSafeMessageName(value: string | null | undefined): string | undefined {
  const cleaned = String(value || "")
    .trim()
    .replace(/[\s<|\\/>]+/g, "_")
    .replace(/[^a-zA-Z0-9_.-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 64);
  return cleaned || undefined;
}

export function applyContextMemory(messages: ChatMessage[], options: ContextMemoryOptions = {}): ChatMessage[] {
  const mode = String(options.contextMode || "").trim().toUpperCase();
  if (mode === "TASK_ONLY") return [];

  let filtered = [...messages];
  const maxMessages = options.contextMaxMessages;
  if (Number.isInteger(maxMessages) && Number(maxMessages) >= 0) {
    filtered = filtered.slice(Math.max(0, filtered.length - Number(maxMessages)));
  }

  const maxWords = options.contextMaxWords;
  if (!Number.isInteger(maxWords) || Number(maxWords) <= 0) return filtered;

  const cap = Number(maxWords);
  const kept: ChatMessage[] = [];
  let used = 0;
  for (let index = filtered.length - 1; index >= 0; index -= 1) {
    const message = filtered[index];
    const count = wordCount(message.content);
    if (used + count <= cap) {
      kept.unshift(message);
      used += count;
      continue;
    }
    const remaining = cap - used;
    if (remaining > 0) {
      kept.unshift({ ...message, content: truncateToLastWords(message.content, remaining) });
    }
    break;
  }
  return kept;
}

/**
 * THE DATA ACCUMULATOR
 * Reconstructs a clean, linear conversation history from raw database ledger events.
 * 
 * @param sessionId The tracking string for the current active user pipeline.
 * @returns A promise that resolves to an array of formatted chat messages.
 */
export async function accumulateSessionHistory(sessionId: string, options: ContextMemoryOptions = {}): Promise<ChatMessage[]> {
  if (!sessionId) {
    throw new Error("Cannot accumulate history without a valid sessionId.");
  }

  // 1. DYNAMIC FETCH: Pull all ledger logs for this session ordered by time
  const ledgerEntries = await prisma.centralDataLedger.findMany({
    where: { sessionId },
    orderBy: { timestamp: 'asc' }, // Ensures chronological order
  });
  const agentIds = Array.from(new Set(ledgerEntries.map((entry) => entry.agentId).filter(Boolean)));
  const agents = agentIds.length
    ? await prisma.agentConfig.findMany({
        where: { id: { in: agentIds } },
        select: { id: true, name: true },
      })
    : [];
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.name]));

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
          name: providerSafeMessageName(agentNames.get(entry.agentId) || entry.agentId) // Identifies exactly which agent said this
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

  return applyContextMemory(messageHistory, options);
}
