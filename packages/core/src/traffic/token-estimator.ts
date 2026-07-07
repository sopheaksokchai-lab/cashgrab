export function estimateTokensFromMessages(messages: { content?: string }[] = []) {
  const chars = messages.reduce((sum, message) => sum + String(message.content ?? "").length, 0);
  return Math.max(1, Math.ceil(chars / 4));
}

export function estimateOutputTokens(maxTokens?: number | null, maxCompletionTokens?: number | null) {
  return maxCompletionTokens ?? maxTokens ?? 1024;
}
