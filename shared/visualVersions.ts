import type { VisualRunAttempt } from "./types";
import { groupVisualAttempts, type VisualAttemptGroup } from "./visualHistory";
import { VISUAL_RETRY_REASONS } from "./visualRetry";

export function visualVersionLabels(versions: VisualRunAttempt[]): Map<string, string> {
  const groups = groupVisualAttempts(versions);
  return new Map(groups.flatMap((group, runIndex) => group.versions.map((version, index) => {
    const step = version.visualRetry?.steps.at(-1);
    const label = step ? `第 ${index + (group.versions[0].visualRetry ? 1 : 0)} 次重试 · ${VISUAL_RETRY_REASONS[step.reason]}` : "初始版本";
    return [version.id, groups.length > 1 ? `运行 ${runIndex + 1} · ${label}` : label] as const;
  })));
}

export function selectedVisualVersions(versions: VisualRunAttempt[], ids: string[]): VisualRunAttempt[] {
  return [...new Set(ids)].map((id) => versions.find((version) => version.id === id))
    .filter((version): version is VisualRunAttempt => !!version).slice(0, 4);
}

/** Pick default comparison pair strictly within a single run's retry versions. */
export function pickInitialComparisonIds(group: VisualAttemptGroup, selectedAttemptId: string | null): string[] | null {
  const previous = group.versions.find((version) => version.id === selectedAttemptId && version.id !== group.latest.id)
    ?? group.versions.filter((version) => version.id !== group.latest.id).at(-1);
  return previous ? [group.latest.id, previous.id] : null;
}

/** Restrict comparison selection IDs to versions belonging to the active retry group. */
export function filterGroupVersionIds(group: VisualAttemptGroup, ids: string[]): string[] {
  return [...new Set(ids)].filter((id) => group.versions.some((version) => version.id === id)).slice(0, 4);
}
