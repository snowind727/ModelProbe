import type { CaseModelRunResult, RunTarget } from "./types";
import { runTargetKey } from "./runTargets";
import { sortVisualHistory, visualHistory } from "./visualHistory";

export interface VisualModelGroup {
  id: string;
  modelIds: string[];
}

/** Group presentation only; stored cards retain their independent identities. */
export function visualModelGroups(modelIds: string[], targets: RunTarget[], enabled = true): VisualModelGroup[] {
  const targetsById = new Map(targets.map((target) => [runTargetKey(target), target]));
  const groups = new Map<string, VisualModelGroup>();
  for (const id of modelIds) {
    const target = targetsById.get(id);
    const key = enabled && target
      ? JSON.stringify([target.providerId, target.modelId, target.reasoningEffort ?? ""])
      : JSON.stringify([id]);
    const group = groups.get(key);
    if (group) group.modelIds.push(id);
    else groups.set(key, { id, modelIds: [id] });
  }
  return [...groups.values()];
}

/** Combine one case's results, selecting the latest attempt for the inline card. */
export function mergeVisualCells<T extends CaseModelRunResult>(cells: T[], modelId: string): T | undefined {
  if (!cells.length) return undefined;
  const attempts = sortVisualHistory(cells.flatMap(visualHistory));
  const live = [...cells].reverse().find((cell) => cell.status === "running" || cell.status === "warming_up");
  const latest = attempts.at(-1);
  const source = live ?? (latest && cells.find((cell) => visualHistory(cell).some((attempt) => attempt.id === latest.id))) ?? cells.at(-1)!;
  if (live || !latest) return { ...source, modelId, visualAttempts: attempts };
  const { id: _id, startedAt: _start, completedAt: _end, ...result } = latest;
  return { ...source, ...result, modelId, visualAttempts: attempts };
}
