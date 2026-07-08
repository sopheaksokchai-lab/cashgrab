import { prisma, ExecutionEventType } from "@repo/database";
import { MultiAgentOrchestrator } from "./runtime";
import { AgentFactory } from "../agents/factory";
import { accumulateSessionHistory, ChatMessage } from "../data/session";
import type { OrchestrationPayload } from "./rule-engine";
import type { NextTask } from "./line-manager";
import { logSessionEvent, writeSessionSummary, writeTaskOutputFile } from "./../logging/file-logger";
import { exportFinalReport } from "../reports/final-report-exporter";
import { applyArtifactOperation } from "../reports/artifact-operations";
import { assertSessionNotCancelled } from "./signals";

export interface WorkflowRunResult {
  sessionId: string;
  turns: number;
  finalAgentId: string;
  finalPayload: OrchestrationPayload;
  finalMessage: string;
  completed: boolean;
  pausedForHuman?: boolean;
}

interface ProcessedWorkflowTask {
  turnCount: number;
  childTasks: any[];
  terminal: boolean;
  finalAgentId: string;
  finalPayload: OrchestrationPayload;
  finalMessage: string;
  pausedForHuman?: boolean;
}

export function extractPayload(content: string): OrchestrationPayload {
  const original = content.trim();
  const candidates: string[] = [content.trim()];
  const embedded = content.match(/\{[\s\S]*\}/);
  if (embedded) candidates.push(embedded[0]);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return {
          ...parsed,
          raw: typeof parsed.raw === "string" && parsed.raw.trim() ? parsed.raw : original,
          parsed,
          status: typeof parsed.status === "string" ? parsed.status : "UNKNOWN",
        };
      }
    } catch {
      continue;
    }
  }

  return { status: "COMPLETE", raw: content };
}

function getPath(source: any, selector?: string | null): any {
  if (!selector) return source;
  const normalized = selector.trim().replace(/^\$\./, '').replace(/^\$/, '');
  return normalized.split('.').filter(Boolean).reduce((value, part) => value == null ? undefined : value[part], source);
}

function setPath(target: any, selector: string, value: any) {
  const parts = selector.split('.').filter(Boolean);
  let cursor = target;
  while (parts.length > 1) {
    const part = parts.shift()!;
    if (!cursor[part] || typeof cursor[part] !== 'object') cursor[part] = {};
    cursor = cursor[part];
  }
  if (parts[0]) cursor[parts[0]] = value;
}

function renderTemplate(template: string, payload: any): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key) => {
    const value = getPath(payload, key);
    if (value === undefined || value === null) return '';
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
}

function payloadForLine(payload: OrchestrationPayload, line: NextTask): any {
  if (line.payloadMode === 'SELECT_PATH') {
    const selected = getPath(payload, line.payloadSelector);
    return { status: payload.status ?? 'COMPLETE', selectedPath: line.payloadSelector ?? null, content: selected ?? null };
  }

  if (line.payloadMode === 'TEMPLATE') {
    return { status: payload.status ?? 'COMPLETE', content: renderTemplate(line.payloadTemplate || '', payload) };
  }

  return payload;
}

function splitItemKey(item: any, index: number): string {
  const raw =
    item?.segment_routing_id ??
    item?.routing_id ??
    item?.id ??
    item?.segment_name ??
    item?.name ??
    `item_${index + 1}`;
  return String(raw).trim().replace(/[^a-zA-Z0-9_.-]+/g, '_') || `item_${index + 1}`;
}

function splitPayloadsForLine(payload: OrchestrationPayload, line: NextTask, selectedPayload: any): any[] {
  if (line.lineType !== 'SPLIT' || !Array.isArray(selectedPayload?.content)) return [selectedPayload];
  return selectedPayload.content.map((item: any, index: number) => ({
    inputPayload: item && typeof item === 'object' && !Array.isArray(item)
      ? item
      : { status: 'SPLIT_ITEM', content: item },
    branchItemKey: splitItemKey(item, index),
    splitIndex: index,
    splitCount: selectedPayload.content.length,
    sourceSelector: line.payloadSelector ?? null,
    parentStatus: payload.status ?? 'COMPLETE',
  }));
}

function splitBranchKey(group: string, splitPayload: any, targetAgentId: string): string {
  const index = Number.isInteger(splitPayload.splitIndex) ? splitPayload.splitIndex : 0;
  const itemKey = splitPayload.branchItemKey || targetAgentId;
  return [group, String(index + 1).padStart(4, '0') + '_' + itemKey].join(':');
}

function payloadToPrompt(payload: any): string {
  if (typeof payload === 'string') return payload;
  if (payload?.content && typeof payload.content === 'string') return payload.content;
  if (payload?.raw && typeof payload.raw === 'string') return payload.raw;
  if (payload?.userMessage && typeof payload.userMessage === 'string') return payload.userMessage;
  return JSON.stringify(payload, null, 2);
}

function normalizeStrategy(value: any) {
  return ['WAIT_FOR_ALL', 'WAIT_FOR_ANY', 'WAIT_FOR_N'].includes(value) ? value : 'WAIT_FOR_ALL';
}

function workflowConcurrency() {
  const value = Number(process.env.BOARDROOM_WORKFLOW_CONCURRENCY ?? 3);
  if (!Number.isFinite(value)) return 3;
  return Math.max(1, Math.min(20, Math.floor(value)));
}

function humanPrompt(action: string, prompt?: string) {
  if (action === "APPROVE") return "Human approved this workflow step. Continue using the previous payload.";
  const cleanPrompt = String(prompt || "").trim();
  return cleanPrompt || "Human responded without extra instructions. Continue using the previous payload.";
}

export class WorkflowRunner {
  private readonly sessionId: string;
  private readonly orchestrator: MultiAgentOrchestrator;
  private readonly factory: AgentFactory;

  constructor(sessionId: string) {
    if (!sessionId) throw new Error("Cannot initialize WorkflowRunner without a valid sessionId.");
    this.sessionId = sessionId;
    this.orchestrator = new MultiAgentOrchestrator(sessionId);
    this.factory = new AgentFactory(this.orchestrator);
  }

  public async runWorkflow(
    userMessage: string,
    entryAgentName = "router-agent",
    workflowId?: string
  ): Promise<WorkflowRunResult> {
    await logSessionEvent(this.sessionId, "WORKFLOW_STARTED", { mode: "workflow", workflowId: workflowId ?? null, entryAgentName, userMessage });
    assertSessionNotCancelled(this.sessionId);
    const entryAgent = await this.factory.createAgentContext(entryAgentName);
    await this.recordUserMessage(entryAgent.id, userMessage, workflowId);

    const rootTask = await (prisma as any).workflowTask.create({
      data: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        agentId: entryAgent.id,
        branchKey: 'root',
        status: 'PENDING',
        inputPayload: { userMessage, status: 'USER_INPUT' } as any,
      },
    });

    const drained = await this.drainWorkflowQueue([rootTask], workflowId);
    const { turns, finalAgentId, finalPayload, finalMessage, pausedForHuman } = drained;

    const result = {
      sessionId: this.sessionId,
      turns,
      finalAgentId,
      finalPayload,
      finalMessage,
      completed: !pausedForHuman,
      pausedForHuman,
    };

    await logSessionEvent(this.sessionId, pausedForHuman ? "WORKFLOW_PAUSED_FOR_HUMAN" : "WORKFLOW_COMPLETED", result);
    await writeSessionSummary(this.sessionId, {
      status: "completed",
      mode: "workflow",
      workflowId: workflowId ?? null,
      entryAgent: entryAgentName,
      turns,
      finalAgentId,
      finalPayload,
    });

    try {
      const exported = await exportFinalReport({
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        entryAgentName,
        turns,
        finalAgentId,
        finalMessage,
        finalPayload,
      });
      await logSessionEvent(this.sessionId, "FINAL_REPORT_EXPORTED", exported);
    } catch (error: any) {
      await logSessionEvent(this.sessionId, "FINAL_REPORT_EXPORT_FAILED", { error: error?.message ?? String(error) });
    }

    return result;
  }

  public async resumeWorkflow(workflowId?: string): Promise<WorkflowRunResult> {
    await logSessionEvent(this.sessionId, "WORKFLOW_RESUME_STARTED", { workflowId: workflowId ?? null });
    assertSessionNotCancelled(this.sessionId);

    const pendingTasks = await (prisma as any).workflowTask.findMany({
      where: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? undefined,
        status: "PENDING",
      },
      orderBy: { createdAt: "asc" },
    });

    if (!pendingTasks.length) {
      const emptyResult = {
        sessionId: this.sessionId,
        turns: 0,
        finalAgentId: "workflow-runner",
        finalPayload: { status: "NO_PENDING_TASKS" },
        finalMessage: "No pending workflow tasks found.",
        completed: true,
        pausedForHuman: false,
      };
      await logSessionEvent(this.sessionId, "WORKFLOW_RESUME_NO_PENDING_TASKS", emptyResult);
      return emptyResult;
    }

    const drained = await this.drainWorkflowQueue(pendingTasks, workflowId);
    const result = {
      sessionId: this.sessionId,
      turns: drained.turns,
      finalAgentId: drained.finalAgentId,
      finalPayload: drained.finalPayload,
      finalMessage: drained.finalMessage,
      completed: !drained.pausedForHuman,
      pausedForHuman: drained.pausedForHuman,
    };

    await logSessionEvent(this.sessionId, drained.pausedForHuman ? "WORKFLOW_RESUME_PAUSED_FOR_HUMAN" : "WORKFLOW_RESUME_COMPLETED", result);
    await writeSessionSummary(this.sessionId, {
      status: "completed",
      mode: "workflow-resume",
      workflowId: workflowId ?? null,
      turns: result.turns,
      finalAgentId: result.finalAgentId,
      finalPayload: result.finalPayload,
    });

    return result;
  }

  private async drainWorkflowQueue(queue: any[], workflowId?: string) {
    let turns = 0;
    let finalAgentId = queue[0]?.agentId ?? "workflow-runner";
    let finalPayload: OrchestrationPayload = { status: "UNKNOWN" };
    let finalMessage = "";
    let pausedForHuman = false;
    const concurrency = workflowConcurrency();
    await logSessionEvent(this.sessionId, "WORKFLOW_CONCURRENCY_SET", { concurrency });

    while (queue.length) {
      assertSessionNotCancelled(this.sessionId);
      const batch = queue.splice(0, concurrency);
      await logSessionEvent(this.sessionId, "WORKFLOW_TASK_BATCH_STARTED", {
        batchSize: batch.length,
        concurrency,
        queuedAfterTake: queue.length,
        turns,
      });

      const results = await Promise.all(batch.map((task) => this.processWorkflowTask(task, workflowId)));
      for (const result of results) {
        turns += result.turnCount;
        finalAgentId = result.finalAgentId;
        finalPayload = result.finalPayload;
        finalMessage = result.finalMessage;
        if ((result as any).pausedForHuman) pausedForHuman = true;
        queue.push(...result.childTasks);
      }
    }

    return { turns, finalAgentId, finalPayload, finalMessage, pausedForHuman };
  }

  private async processWorkflowTask(task: any, workflowId?: string): Promise<ProcessedWorkflowTask> {
    assertSessionNotCancelled(this.sessionId);
    const childTasks: any[] = [];
    const agent = await this.factory.createAgentContextById(task.agentId);
    let finalPayload: OrchestrationPayload = { status: "UNKNOWN" };
    let finalMessage = "";
    let pausedForHuman = false;

    await (prisma as any).workflowTask.update({
      where: { id: task.id },
      data: { status: 'RUNNING', startedAt: new Date() },
    });

    try {
      const history: ChatMessage[] = await accumulateSessionHistory(this.sessionId);
      const taskPrompt = payloadToPrompt(task.inputPayload);
      const conversation: ChatMessage[] = [...history, { role: 'user', content: taskPrompt }];

      const reply = await this.orchestrator.executeAgentLlmTurn(agent, conversation, {
        workflowId: workflowId ?? null,
        lineId: task.lineId ?? null,
        taskId: task.id,
        branchKey: task.branchKey ?? null,
      });

      finalMessage = reply?.content ?? "";
      finalPayload = extractPayload(finalMessage);
      const outputFile = await writeTaskOutputFile(this.sessionId, {
        turn: 0,
        taskId: task.id,
        agentName: agent.name,
        branchKey: task.branchKey ?? null,
        kind: "llm-output",
        content: finalMessage,
      });
      if (outputFile) {
        (finalPayload as any).outputFile = outputFile;
      }

      if (task.lineId) {
        const incomingLine = await prisma.orchestrationLine.findUnique({
          where: { id: task.lineId },
          include: {
            sourceAgent: { select: { name: true } },
            targetAgent: { select: { name: true } },
          },
        });
        if (incomingLine?.artifactOperation === "RENDER_REPORT_PDF") {
          finalPayload = await applyArtifactOperation({
            lineId: incomingLine.id,
            lineName: incomingLine.name,
            artifactOperation: incomingLine.artifactOperation,
            artifactInputType: incomingLine.artifactInputType,
            artifactSchema: incomingLine.artifactSchema,
            artifactOutputFormats: incomingLine.artifactOutputFormats,
            artifactDedupeKeys: incomingLine.artifactDedupeKeys,
            artifactFileName: incomingLine.artifactFileName,
          }, finalPayload, {
            sessionId: this.sessionId,
            workflowId: workflowId ?? null,
            sourceAgentId: incomingLine.sourceAgentId,
            targetAgentId: incomingLine.targetAgentId,
          });
        }
      }

      await (prisma as any).workflowTask.update({
        where: { id: task.id },
        data: { status: 'COMPLETED', outputPayload: finalPayload as any, completedAt: new Date() },
      });

      const step = await this.orchestrator.resolveNextAgent(agent.id, finalPayload, workflowId);

      if (!step.nextTasks.length) {
        return {
          turnCount: 1,
          childTasks,
          terminal: true,
          finalAgentId: agent.id,
          finalPayload,
          finalMessage,
        };
      }

      const processedSplitGroups = new Set<string>();

      for (const next of step.nextTasks) {
          let selectedPayload = payloadForLine(finalPayload, next);
          if (next.lineType === 'MERGE') {
            const branchKey = task.branchKey || next.mergeGroup || next.lineId;
            const payloadWithMeta = { ...selectedPayload, taskId: task.id, branchKey };
            await this.orchestrator.executeAgentHop(agent.id, next.targetAgentId, payloadWithMeta as any, workflowId);

            const mergeTask = await (prisma as any).workflowTask.update({
              where: { id: task.id },
              data: { mergeGroup: next.mergeGroup ?? next.lineId },
            });
            const released = await this.releaseMergeIfReady(next, mergeTask, workflowId);
            if (released) childTasks.push(released);
            continue;
          }

          if (next.lineType === 'RETRY') {
            const limit = next.retryLimit ?? 3;
            const retryCount = await (prisma as any).workflowTask.count({
              where: { sessionId: this.sessionId, lineId: next.lineId, agentId: next.targetAgentId },
            });
            if (retryCount >= limit) {
              await logSessionEvent(this.sessionId, 'RETRY_LIMIT_REACHED', { lineId: next.lineId, targetAgentId: next.targetAgentId, limit });
              continue;
            }
            if (next.retryPrompt) {
              (selectedPayload as any).retryInstruction = renderTemplate(next.retryPrompt, finalPayload);
            }
          }

          if (next.lineType === 'HUMAN_WAIT') {
            selectedPayload = await applyArtifactOperation(next, selectedPayload, {
              sessionId: this.sessionId,
              workflowId: workflowId ?? null,
              sourceAgentId: agent.id,
              targetAgentId: next.targetAgentId,
            });

            const branchKey = task.branchKey || next.lineId;
            await this.createHumanWaitTask({
              next,
              sourceAgentId: agent.id,
              parentTaskId: task.id,
              workflowId,
              branchKey,
              selectedPayload,
            });
            pausedForHuman = true;
            continue;
          }

          if (next.lineType === 'SPLIT' && Array.isArray(selectedPayload?.content)) {
            const groupKey = next.splitGroup || next.lineId;
            const splitTargets = step.nextTasks.filter((candidate) =>
              candidate.lineType === 'SPLIT' && (candidate.splitGroup || candidate.lineId) === groupKey
            );

            if (splitTargets.length > 1) {
              if (processedSplitGroups.has(groupKey)) continue;
              processedSplitGroups.add(groupKey);

              const splitPayloads = splitPayloadsForLine(finalPayload, next, selectedPayload);
              await logSessionEvent(this.sessionId, 'SPLIT_DISTRIBUTED', {
                splitGroup: groupKey,
                selector: next.payloadSelector ?? null,
                itemCount: splitPayloads.length,
                targetCount: splitTargets.length,
                targetAgentIds: splitTargets.map((target) => target.targetAgentId),
                lineIds: splitTargets.map((target) => target.lineId),
              });

              for (let splitIndex = 0; splitIndex < splitPayloads.length; splitIndex++) {
                const splitPayload = splitPayloads[splitIndex];
                const targetLine = splitTargets[splitIndex % splitTargets.length];
                const branchKey = splitBranchKey(groupKey, splitPayload, targetLine.targetAgentId);
                const childInputPayload = splitPayload.inputPayload ?? selectedPayload;
                const payloadWithMeta = {
                  ...childInputPayload,
                  taskId: task.id,
                  branchKey,
                  splitIndex: splitPayload.splitIndex,
                  splitCount: splitPayload.splitCount,
                  splitGroup: groupKey,
                  assignedTargetIndex: splitIndex % splitTargets.length,
                  assignedTargetCount: splitTargets.length,
                  sourceSelector: splitPayload.sourceSelector,
                  parentStatus: splitPayload.parentStatus,
                };

                await this.orchestrator.executeAgentHop(agent.id, targetLine.targetAgentId, payloadWithMeta as any, workflowId);

                const childTask = await (prisma as any).workflowTask.create({
                  data: {
                    sessionId: this.sessionId,
                    workflowId: workflowId ?? null,
                    agentId: targetLine.targetAgentId,
                    lineId: targetLine.lineId,
                    parentTaskId: task.id,
                    branchKey,
                    splitGroup: groupKey,
                    mergeGroup: targetLine.mergeGroup ?? null,
                    status: 'PENDING',
                    inputPayload: childInputPayload as any,
                  },
                });
                childTasks.push(childTask);
              }

              continue;
            }
          }

          if (next.lineType !== 'SPLIT') {
            selectedPayload = await applyArtifactOperation(next, selectedPayload, {
              sessionId: this.sessionId,
              workflowId: workflowId ?? null,
              sourceAgentId: agent.id,
              targetAgentId: next.targetAgentId,
            });
          }

          const splitPayloads = splitPayloadsForLine(finalPayload, next, selectedPayload);
          if (next.lineType === 'SPLIT' && Array.isArray(selectedPayload?.content)) {
            await logSessionEvent(this.sessionId, 'SPLIT_EXPANDED', {
              lineId: next.lineId,
              splitGroup: next.splitGroup ?? next.lineId,
              selector: next.payloadSelector ?? null,
              itemCount: splitPayloads.length,
              targetAgentId: next.targetAgentId,
            });
          }

          for (const splitPayload of splitPayloads) {
            const branchKey = next.lineType === 'SPLIT'
              ? splitBranchKey(next.splitGroup || next.lineId, splitPayload, next.targetAgentId)
              : task.branchKey || next.mergeGroup || next.lineId;
            const childInputPayload = splitPayload.inputPayload ?? selectedPayload;
            const payloadWithMeta = {
              ...childInputPayload,
              taskId: task.id,
              branchKey,
              splitIndex: splitPayload.splitIndex,
              splitCount: splitPayload.splitCount,
              sourceSelector: splitPayload.sourceSelector,
              parentStatus: splitPayload.parentStatus,
            };

            await this.orchestrator.executeAgentHop(agent.id, next.targetAgentId, payloadWithMeta as any, workflowId);

            const childTask = await (prisma as any).workflowTask.create({
              data: {
                sessionId: this.sessionId,
                workflowId: workflowId ?? null,
                agentId: next.targetAgentId,
                lineId: next.lineId,
                parentTaskId: task.id,
                branchKey,
                splitGroup: next.splitGroup ?? null,
                mergeGroup: next.mergeGroup ?? null,
                status: 'PENDING',
                inputPayload: childInputPayload as any,
              },
            });
            childTasks.push(childTask);
          }
        }

      return {
        turnCount: 1,
        childTasks,
        terminal: step.isWorkflowComplete,
        finalAgentId: agent.id,
        finalPayload,
        finalMessage,
        pausedForHuman,
      };
    } catch (error: any) {
      await (prisma as any).workflowTask.update({
        where: { id: task.id },
        data: { status: 'FAILED', errorMessage: error?.message ?? 'Unknown task failure', completedAt: new Date() },
      });
      throw error;
    }
  }

  private async createHumanWaitTask(input: {
    next: NextTask;
    sourceAgentId: string;
    parentTaskId: string;
    workflowId?: string;
    branchKey?: string | null;
    selectedPayload: any;
  }) {
    const { next, sourceAgentId, parentTaskId, workflowId, branchKey, selectedPayload } = input;
    const humanTask = await (prisma as any).humanTask.create({
      data: {
        title: next.lineName ? `Human input required: ${next.lineName}` : "Human input required",
        description: next.humanInstructions || "Approve this workflow step or respond with prompt instructions for the next AI worker.",
        status: "WAITING_WORKFLOW",
        assigneeHumanAgentId: next.humanAssigneeId ?? null,
        workflowId: workflowId ?? null,
        sessionId: this.sessionId,
        workflowLineId: next.lineId,
        parentWorkflowTaskId: parentTaskId,
        targetAgentId: next.targetAgentId,
        actionType: "RESPOND_OR_APPROVE",
        inputPayload: {
          status: "WAITING_FOR_HUMAN",
          sourceAgentId,
          targetAgentId: next.targetAgentId,
          lineId: next.lineId,
          lineName: next.lineName ?? null,
          branchKey: branchKey ?? null,
          payload: selectedPayload,
        } as any,
      },
    });

    await prisma.centralDataLedger.create({
      data: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        lineId: next.lineId,
        taskId: parentTaskId,
        branchKey: branchKey ?? null,
        agentId: sourceAgentId,
        eventType: ExecutionEventType.TOOL_EXECUTION,
        inputPayload: { selectedPayload, targetAgentId: next.targetAgentId } as any,
        outputPayload: {
          status: "WAITING_FOR_HUMAN",
          humanTaskId: humanTask.id,
          assigneeHumanAgentId: next.humanAssigneeId ?? null,
        } as any,
      },
    });

    await logSessionEvent(this.sessionId, "HUMAN_WAIT_CREATED", {
      humanTaskId: humanTask.id,
      lineId: next.lineId,
      targetAgentId: next.targetAgentId,
      assigneeHumanAgentId: next.humanAssigneeId ?? null,
    });
  }

  public static buildHumanResumePayload(task: any, action: string, prompt?: string) {
    const inputPayload = task.inputPayload || {};
    const previousPayload = inputPayload.payload ?? inputPayload;
    return {
      status: action === "APPROVE" ? "HUMAN_APPROVED" : "HUMAN_RESPONDED",
      humanAction: action,
      humanPrompt: humanPrompt(action, prompt),
      humanTaskId: task.id,
      previousPayload,
    };
  }

  private async releaseMergeIfReady(next: NextTask, completedTask: any, workflowId?: string) {
    const mergeGroup = next.mergeGroup || next.lineId;
    const strategy = normalizeStrategy(next.mergeStrategy);
    const targetAgentId = next.targetAgentId;

    const mergeLineCount = await prisma.orchestrationLine.count({
      where: { workflowId: workflowId ?? undefined, targetAgentId, mergeGroup, lineType: 'MERGE' as any, isActive: true },
    });
    const splitTaskCount = await (prisma as any).workflowTask.count({
      where: { sessionId: this.sessionId, workflowId: workflowId ?? undefined, splitGroup: mergeGroup },
    });
    const requiredCount = strategy === 'WAIT_FOR_ANY'
      ? 1
      : (strategy === 'WAIT_FOR_N'
        ? (next.requiredCount ?? 1)
        : (next.requiredCount ?? (splitTaskCount || mergeLineCount || 1)));

    const gate = await (prisma as any).workflowMergeGate.upsert({
      where: { sessionId_mergeGroup_targetAgentId: { sessionId: this.sessionId, mergeGroup, targetAgentId } },
      create: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        mergeGroup,
        targetAgentId,
        strategy,
        requiredCount,
        status: 'WAITING',
      },
      update: { strategy, requiredCount },
    });

    if (gate.status === 'COMPLETED') return null;

    const completedInputs = await (prisma as any).workflowTask.findMany({
      where: { sessionId: this.sessionId, workflowId: workflowId ?? undefined, mergeGroup, status: 'COMPLETED' },
      orderBy: { completedAt: 'asc' },
    });

    const distinctInputs = new Map<string, any>();
    for (const input of completedInputs) {
      distinctInputs.set(input.branchKey || input.agentId, input);
    }
    const ready = distinctInputs.size >= requiredCount;
    if (!ready) {
      await logSessionEvent(this.sessionId, 'MERGE_WAITING', { mergeGroup, targetAgentId, readyCount: distinctInputs.size, requiredCount });
      return null;
    }

    const mergedPayload: any = {
      status: 'MERGED',
      mergeGroup,
      inputs: {},
      inputList: [],
    };
    for (const input of distinctInputs.values()) {
      const key = input.branchKey || input.agentId;
      mergedPayload.inputs[key] = input.outputPayload;
      mergedPayload.inputList.push({
        key,
        agentId: input.agentId,
        taskId: input.id,
        branchKey: input.branchKey,
        output: input.outputPayload,
      });
    }

    const claimed = await (prisma as any).workflowMergeGate.updateMany({
      where: { id: gate.id, status: 'WAITING' },
      data: { status: 'COMPLETED', inputPayload: mergedPayload as any },
    });
    if (!claimed.count) return null;

    const mergedWithArtifacts = await applyArtifactOperation(next, mergedPayload, {
      sessionId: this.sessionId,
      workflowId: workflowId ?? null,
      targetAgentId,
    });

    await (prisma as any).workflowMergeGate.update({
      where: { id: gate.id },
      data: { inputPayload: mergedWithArtifacts as any },
    });

    await logSessionEvent(this.sessionId, 'MERGE_RELEASED', { mergeGroup, targetAgentId, requiredCount, readyCount: distinctInputs.size });

    return (prisma as any).workflowTask.create({
      data: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        agentId: targetAgentId,
        lineId: next.lineId,
        parentTaskId: completedTask.id,
        branchKey: mergeGroup + ':merged',
        mergeGroup,
        status: 'PENDING',
        inputPayload: mergedWithArtifacts as any,
      },
    });
  }

  public async runDirectTurn(agentName: string, userMessage: string) {
    await logSessionEvent(this.sessionId, "DIRECT_TURN_STARTED", { mode: "direct", agentName, userMessage });
    assertSessionNotCancelled(this.sessionId);
    const agent = await this.factory.createAgentContext(agentName);

    await this.recordUserMessage(agent.id, userMessage);
    const conversation = await accumulateSessionHistory(this.sessionId);

    const reply = await this.orchestrator.executeAgentLlmTurn(agent, conversation);

    const result = {
      sessionId: this.sessionId,
      agentId: agent.id,
      message: reply?.content ?? "",
    };

    await logSessionEvent(this.sessionId, "DIRECT_TURN_COMPLETED", result);
    await writeSessionSummary(this.sessionId, {
      status: "completed",
      mode: "direct",
      entryAgent: agentName,
      turns: 1,
      finalAgentId: agent.id,
      finalPayload: { message: result.message },
    });

    return result;
  }

  private async recordUserMessage(agentId: string, userMessage: string, workflowId?: string): Promise<void> {
    await prisma.centralDataLedger.create({
      data: {
        sessionId: this.sessionId,
        workflowId: workflowId ?? null,
        agentId,
        eventType: ExecutionEventType.AGENT_HOP,
        inputPayload: {
          description: "User message injected into session",
          userMessage,
        } as any,
        outputPayload: { status: "USER_INPUT" } as any,
      },
    });
    await logSessionEvent(this.sessionId, "USER_MESSAGE", { agentId, workflowId: workflowId ?? null, userMessage });
  }
}
