import { RuleEngine, OrchestrationPayload } from './rule-engine';

export type LineType = 'NORMAL' | 'SPLIT' | 'MERGE' | 'HUMAN_WAIT' | 'RETRY' | 'FALLBACK';
export type PayloadMode = 'FULL_OUTPUT' | 'SELECT_PATH' | 'TEMPLATE' | 'WAKE_ONLY';
export type MergeStrategy = 'WAIT_FOR_ALL' | 'WAIT_FOR_ANY' | 'WAIT_FOR_N';

export interface WorkflowEdge {
  id: string;
  name?: string;
  sourceAgentId: string;
  targetAgentId: string;
  conditionRule: any;
  isLoopClosing: boolean;
  priority?: number;
  lineType?: LineType;
  payloadMode?: PayloadMode;
  payloadSelector?: string | null;
  payloadTemplate?: string | null;
  splitGroup?: string | null;
  mergeGroup?: string | null;
  mergeStrategy?: MergeStrategy | null;
  requiredCount?: number | null;
  retryLimit?: number | null;
  retryPrompt?: string | null;
  fallbackOrder?: number | null;
  humanAssigneeId?: string | null;
  humanInstructions?: string | null;
  artifactOperation?: string | null;
  artifactInputType?: string | null;
  artifactSchema?: string | null;
  artifactOutputFormats?: string[] | null;
  artifactDedupeKeys?: string[] | null;
  artifactFileName?: string | null;
}

export interface NextTask {
  lineId: string;
  lineName?: string;
  targetAgentId: string;
  lineType: LineType;
  payloadMode: PayloadMode;
  payloadSelector?: string | null;
  payloadTemplate?: string | null;
  splitGroup?: string | null;
  mergeGroup?: string | null;
  mergeStrategy?: MergeStrategy | null;
  requiredCount?: number | null;
  retryLimit?: number | null;
  retryPrompt?: string | null;
  humanAssigneeId?: string | null;
  humanInstructions?: string | null;
  artifactOperation?: string | null;
  artifactInputType?: string | null;
  artifactSchema?: string | null;
  artifactOutputFormats?: string[] | null;
  artifactDedupeKeys?: string[] | null;
  artifactFileName?: string | null;
  isLoopClosing: boolean;
}

export interface StepResult {
  nextAgentId: string | null;
  nextTasks: NextTask[];
  isWorkflowComplete: boolean;
}

function normalizeLineType(value: any): LineType {
  return ['NORMAL', 'SPLIT', 'MERGE', 'HUMAN_WAIT', 'RETRY', 'FALLBACK'].includes(value) ? value : 'NORMAL';
}

function normalizePayloadMode(value: any): PayloadMode {
  return ['FULL_OUTPUT', 'SELECT_PATH', 'TEMPLATE', 'WAKE_ONLY'].includes(value) ? value : 'FULL_OUTPUT';
}

function toNextTask(line: WorkflowEdge): NextTask {
  return {
    lineId: line.id,
    lineName: line.name,
    targetAgentId: line.targetAgentId,
    lineType: normalizeLineType(line.lineType),
    payloadMode: normalizePayloadMode(line.payloadMode),
    payloadSelector: line.payloadSelector ?? null,
    payloadTemplate: line.payloadTemplate ?? null,
    splitGroup: line.splitGroup ?? null,
    mergeGroup: line.mergeGroup ?? null,
    mergeStrategy: line.mergeStrategy ?? null,
    requiredCount: line.requiredCount ?? null,
    retryLimit: line.retryLimit ?? null,
    retryPrompt: line.retryPrompt ?? null,
    humanAssigneeId: line.humanAssigneeId ?? null,
    humanInstructions: line.humanInstructions ?? null,
    artifactOperation: line.artifactOperation ?? null,
    artifactInputType: line.artifactInputType ?? null,
    artifactSchema: line.artifactSchema ?? null,
    artifactOutputFormats: line.artifactOutputFormats ?? [],
    artifactDedupeKeys: line.artifactDedupeKeys ?? [],
    artifactFileName: line.artifactFileName ?? null,
    isLoopClosing: line.isLoopClosing,
  };
}

export class LineManager {
  /**
   * Resolves where data flows next. Normal routes are alternatives; SPLIT routes
   * fire together; FALLBACK routes are considered only after normal routes miss.
   */
  public static resolveNextStep(
    currentAgentId: string,
    payload: OrchestrationPayload,
    activeLines: WorkflowEdge[]
  ): StepResult {
    const viableLines = activeLines
      .filter(line => line.sourceAgentId === currentAgentId)
      .sort((a, b) => {
        const aType = normalizeLineType(a.lineType);
        const bType = normalizeLineType(b.lineType);
        const aFallback = aType === 'FALLBACK' ? 1 : 0;
        const bFallback = bType === 'FALLBACK' ? 1 : 0;
        if (aFallback !== bFallback) return aFallback - bFallback;
        const priorityDelta = (a.priority ?? 1) - (b.priority ?? 1);
        if (priorityDelta) return priorityDelta;
        return (a.fallbackOrder ?? 0) - (b.fallbackOrder ?? 0);
      });

    const primaryMatches = viableLines.filter(line => normalizeLineType(line.lineType) !== 'FALLBACK' && RuleEngine.evaluate(payload, line.conditionRule));

    if (primaryMatches.length) {
      const splitMatches = primaryMatches.filter(line => normalizeLineType(line.lineType) === 'SPLIT');
      const selected = splitMatches.length ? splitMatches : [primaryMatches[0]];
      const nextTasks = selected.map(toNextTask);
      return {
        nextAgentId: nextTasks[0]?.targetAgentId ?? null,
        nextTasks,
        isWorkflowComplete: nextTasks.some(task => task.isLoopClosing && payload.status === 'COMPLETE'),
      };
    }

    const fallback = viableLines.find(line => normalizeLineType(line.lineType) === 'FALLBACK' && RuleEngine.evaluate(payload, line.conditionRule));
    if (fallback) {
      const nextTask = toNextTask(fallback);
      return { nextAgentId: nextTask.targetAgentId, nextTasks: [nextTask], isWorkflowComplete: false };
    }

    return { nextAgentId: null, nextTasks: [], isWorkflowComplete: true };
  }
}
