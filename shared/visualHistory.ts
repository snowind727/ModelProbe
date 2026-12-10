import type { CaseModelRunResult, VisualRunAttempt } from "./types";

export function snapshotVisualAttempt(result: CaseModelRunResult, id: string, startedAt?: string, completedAt?: string): VisualRunAttempt {
  return {
    id, startedAt, completedAt,
    modelName: result.modelName,
    status: result.status,
    errorMessage: result.errorMessage,
    thinkingText: result.thinkingText,
    answerText: result.answerText,
    rawContent: result.rawContent,
    metrics: result.metrics ? { ...result.metrics } : undefined,
    stages: result.stages?.map((stage) => ({ ...stage, metrics: stage.metrics ? { ...stage.metrics } : undefined })),
    activeStage: result.activeStage,
  };
}

export function visualHistory(result: CaseModelRunResult): VisualRunAttempt[] {
  if (result.visualAttempts) return sortVisualHistory(result.visualAttempts);
  if (!["completed", "error", "aborted"].includes(result.status)) return [];
  // Older saved runs have one result and no attempt timestamp.
  return [snapshotVisualAttempt(result, `legacy:${result.caseId}:${result.modelId}`)];
}

/** Stable oldest-first ordering; legacy undated attempts precede timestamped runs. */
export function sortVisualHistory(history: VisualRunAttempt[]): VisualRunAttempt[] {
  const attempts = new Map<string, VisualRunAttempt>();
  for (const attempt of history) attempts.set(attempt.id, attempt);
  const time = (attempt: VisualRunAttempt) => {
    const parsed = Date.parse(attempt.startedAt ?? attempt.completedAt ?? "");
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  };
  return [...attempts.values()].sort((a, b) => {
    const left = time(a), right = time(b);
    return left === right ? 0 : left < right ? -1 : 1;
  });
}

export function mergeVisualHistory(previous: CaseModelRunResult, next: CaseModelRunResult): VisualRunAttempt[] {
  return sortVisualHistory([...visualHistory(previous), ...visualHistory(next)]);
}
