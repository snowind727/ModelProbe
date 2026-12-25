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
    originalMessages: result.originalMessages?.map((message) => ({ ...message })),
    visualDestination: result.visualDestination ? { ...result.visualDestination } : undefined,
    visualRetry: result.visualRetry ? {
      sourceAttemptId: result.visualRetry.sourceAttemptId,
      stageIndex: result.visualRetry.stageIndex,
      steps: result.visualRetry.steps.map((step) => ({
        ...step,
        diagnostics: step.diagnostics?.slice(),
        runtimeErrors: step.runtimeErrors?.slice(),
      })),
    } : undefined,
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

export interface VisualAttemptGroup {
  id: string;
  latest: VisualRunAttempt;
  versions: VisualRunAttempt[];
}

/** Keep retries inside their original run while retaining every stored version. */
export function groupVisualAttempts(history: VisualRunAttempt[]): VisualAttemptGroup[] {
  const attempts = sortVisualHistory(history);
  const byId = new Map(attempts.map((attempt) => [attempt.id, attempt]));
  const rootId = (attempt: VisualRunAttempt): string => {
    let current = attempt;
    const visited = new Set([current.id]);
    while (current.visualRetry) {
      const parentId = current.visualRetry.sourceAttemptId;
      if (visited.has(parentId)) return [...visited].sort()[0];
      const parent = byId.get(parentId);
      if (!parent) return parentId;
      visited.add(parentId);
      current = parent;
    }
    return current.id;
  };
  const groups = new Map<string, VisualAttemptGroup>();
  for (const attempt of attempts) {
    const id = rootId(attempt);
    const group = groups.get(id);
    if (group) {
      group.versions.push(attempt);
      group.latest = attempt;
    } else groups.set(id, { id, latest: attempt, versions: [attempt] });
  }
  return [...groups.values()];
}

export interface VisualAttemptPosition {
  /** 1-based original run round within the same model timeline. */
  round: number;
  /** 1-based retry ordinal inside the round; omitted for the original version. */
  retry?: number;
}

/** Map every stored version to its original run round and retry ordinal. */
export function visualAttemptPositions(history: VisualRunAttempt[]): Map<string, VisualAttemptPosition> {
  const positions = new Map<string, VisualAttemptPosition>();
  groupVisualAttempts(history).forEach((group, groupIndex) => {
    const offset = group.versions[0]?.visualRetry ? 1 : 0;
    group.versions.forEach((version, versionIndex) => {
      positions.set(version.id, {
        round: groupIndex + 1,
        ...(version.visualRetry ? { retry: versionIndex + offset } : {}),
      });
    });
  });
  return positions;
}
