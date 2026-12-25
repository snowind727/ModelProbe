import type { CaseModelRunResult, RunRecord, RunSummary } from "../../../shared/types";
import { mergeVisualCells, visualModelGroups } from "../../../shared/visualGroups";
import { visualAttemptPositions, visualHistory, type VisualAttemptPosition } from "../../../shared/visualHistory";

export function summarizeRun(run: RunRecord): RunSummary {
  const groups = visualModelGroups(run.models.map((model) => model.id), run.request.targets ?? [], run.cases.every((item) => item.kind === "visual"));
  const models = groups.map((group) => run.models.find((model) => model.id === group.id)!);
  const summarizeResult = (result: CaseModelRunResult, startedAt?: string, completedAt?: string, position?: VisualAttemptPosition) => {
    const stages = result.stages?.filter((stage) => stage.kind === "generation") ?? [];
    return {
      caseId: result.caseId,
      contextLength: result.contextLength,
      modelId: result.modelId,
      modelName: result.modelName,
      status: result.status,
      errorMessage: result.errorMessage,
      metrics: result.metrics,
      hasAnswer: !!result.answerText?.trim(),
      stageCount: stages.length,
      completedStageCount: stages.filter((stage) => stage.status === "completed").length,
      ...(position ? {
        attemptRound: position.round,
        ...(position.retry != null ? { attemptRetry: position.retry } : {}),
      } : {}),
      startedAt, completedAt,
    };
  };
  return {
    id: run.id,
    createdAt: run.createdAt,
    status: run.status,
    executionMode: run.request.executionMode,
    warmup: run.request.warmup,
    repeatCount: run.request.repeatCount,
    caseTitles: run.cases.map((item) => item.title),
    modelNames: models.map((item) => item.name),
    cases: run.cases.map(({ id, title, kind, renderMode, autoSplit, contextLengths, contextWindow, maxTokens, attachmentNames }) => ({
      id, title, kind, renderMode, autoSplit, contextLengths, contextWindow, maxTokens, attachmentNames,
    })),
    models: models.map(({ id, name, isLocal, engine }) => ({ id, name, isLocal, engine })),
    results: run.chatSeed ? run.results.map(result => summarizeResult(result)) : groups.flatMap((group) => run.cases.flatMap((testCase) => {
      const members = run.results.filter((result) => result.caseId === testCase.id && group.modelIds.includes(result.modelId));
      if (testCase.kind !== "visual") return members.map((result) => summarizeResult(result));
      const merged = mergeVisualCells(members, group.id);
      if (!merged) return [];
      const attempts = visualHistory(merged);
      if (!attempts.length) return [summarizeResult(merged)];
      const positions = visualAttemptPositions(attempts);
      return attempts.map((attempt) => summarizeResult(
        { ...merged, ...attempt },
        attempt.startedAt,
        attempt.completedAt,
        positions.get(attempt.id),
      ));
    })),
  };
}
