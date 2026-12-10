import type { RunTarget } from "./types";

export function runTargetKey(target: RunTarget): string {
  return target.cardId || `${target.providerId}::${target.modelId}${target.reasoningEffort ? `::${target.reasoningEffort}` : ""}`;
}
