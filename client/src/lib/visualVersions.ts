import type { VisualRunAttempt } from "@shared/types";
import { groupVisualAttempts } from "@shared/visualHistory";
import { VISUAL_RETRY_REASONS } from "@shared/visualRetry";

export function visualVersionLabels(versions: VisualRunAttempt[]): Map<string, string> {
  return new Map(groupVisualAttempts(versions).flatMap((group, runIndex) => group.versions.map((version, index) => {
    const step = version.visualRetry?.steps.at(-1);
    const label = step ? `第 ${index + (group.versions[0].visualRetry ? 1 : 0)} 次重试 · ${VISUAL_RETRY_REASONS[step.reason]}` : "初始版本";
    return [version.id, `运行 ${runIndex + 1} · ${label}`] as const;
  })));
}

export function selectedVisualVersions(versions: VisualRunAttempt[], ids: string[]): VisualRunAttempt[] {
  return [...new Set(ids)].map((id) => versions.find((version) => version.id === id))
    .filter((version): version is VisualRunAttempt => !!version).slice(0, 4);
}
