// 📑 A simple, thread-safe memory map to track active cancel tokens
export const activeExecutionSignals = new Map<string, AbortController>();

const cancelledExecutionSessions = new Set<string>();

export function requestSessionCancellation(sessionId: string) {
  cancelledExecutionSessions.add(sessionId);
  const activeController = activeExecutionSignals.get(sessionId);
  if (!activeController) return false;
  activeController.abort();
  activeExecutionSignals.delete(sessionId);
  return true;
}

export function isSessionCancellationRequested(sessionId: string) {
  return cancelledExecutionSessions.has(sessionId);
}

export function clearSessionCancellation(sessionId: string) {
  cancelledExecutionSessions.delete(sessionId);
}

export function assertSessionNotCancelled(sessionId: string) {
  if (isSessionCancellationRequested(sessionId)) {
    throw new Error("EXECUTION_ABORTED_BY_ADMIN");
  }
}
