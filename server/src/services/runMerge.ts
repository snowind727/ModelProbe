import type { CaseModelRunResult, RunModelMeta, RunRecord, RunTarget, StartRunRequest } from "../../../shared/types";
import { mergeVisualHistory } from "../../../shared/visualHistory";
import { runTargetKey as targetKeyOf } from "../../../shared/runTargets";

export { targetKeyOf };

export function normalizeOverrideParams(
  input: StartRunRequest["overrideParams"],
): StartRunRequest["overrideParams"] {
  if (!input || typeof input !== "object") return undefined;
  const next: NonNullable<StartRunRequest["overrideParams"]> = {};
  if (typeof input.temperature === "number" && Number.isFinite(input.temperature)) {
    next.temperature = input.temperature;
  }
  if (typeof input.thinkingBudgetRatio === "number" && Number.isFinite(input.thinkingBudgetRatio)) {
    next.thinkingBudgetRatio = input.thinkingBudgetRatio;
  }
  return Object.keys(next).length ? next : undefined;
}

/**
 * 按字段合并覆盖参数：
 * - patch 为 undefined：未传递配置，完整保留已有参数；
 * - 传入 thinkingBudgetRatio 数字：修改预算并保留其他已有字段；
 * - 显式传空对象或 thinkingBudgetRatio 为空值：主动清空预算，同时保留 temperature 等其他字段。
 */
export function mergeOverrideParams(
  existing: StartRunRequest["overrideParams"],
  patch: StartRunRequest["overrideParams"],
): StartRunRequest["overrideParams"] {
  if (patch === undefined) return normalizeOverrideParams(existing);
  const next: NonNullable<StartRunRequest["overrideParams"]> = { ...(normalizeOverrideParams(existing) ?? {}) };
  const normalizedPatch = normalizeOverrideParams(patch);
  if (normalizedPatch?.temperature !== undefined) next.temperature = normalizedPatch.temperature;
  if (normalizedPatch?.thinkingBudgetRatio !== undefined) {
    next.thinkingBudgetRatio = normalizedPatch.thinkingBudgetRatio;
  } else if (Object.hasOwn(patch, "thinkingBudgetRatio") || Object.keys(patch).length === 0) {
    delete next.thinkingBudgetRatio;
  }
  return Object.keys(next).length ? next : undefined;
}

function stepResultKey(caseId: string, modelId: string, contextLength?: number): string {
  const stepKey = contextLength != null ? `${caseId}@${contextLength}` : caseId;
  return `${stepKey}::${modelId}`;
}

export interface RunMergePatch {
  models: RunModelMeta[];
  targets?: RunTarget[];
  results: CaseModelRunResult[];
  replaceModelId?: string;
  /** 传 undefined 表示保持原配置；传对象时按字段合并，显式清空预算会保留其他已有字段。 */
  overrideParams?: StartRunRequest["overrideParams"];
  aborted?: boolean;
  fatal?: boolean;
}

export function mergeRunRecord(existing: RunRecord, patch: RunMergePatch): RunRecord {
  const singleReplaceId = patch.models.length === 1 && patch.replaceModelId ? patch.replaceModelId : undefined;

  const mergedModels: RunModelMeta[] = [...existing.models];
  for (const newModel of patch.models) {
    const matchId = singleReplaceId ?? newModel.id;
    const idx = mergedModels.findIndex((item) => item.id === matchId || item.id === newModel.id);
    if (idx >= 0) {
      mergedModels[idx] = newModel;
      // 若同时存在旧 id 与新 id，去重保留已替换位置
      for (let i = mergedModels.length - 1; i >= 0; i -= 1) {
        if (i !== idx && (mergedModels[i].id === matchId || mergedModels[i].id === newModel.id)) {
          mergedModels.splice(i, 1);
        }
      }
    } else {
      mergedModels.push(newModel);
    }
  }

  let mergedTargets: RunTarget[] | undefined = existing.request.targets;
  if (Array.isArray(existing.request.targets)) {
    const nextTargets = [...existing.request.targets];
    for (const newTarget of patch.targets ?? []) {
      const newKey = targetKeyOf(newTarget);
      const matchKey = singleReplaceId ?? newKey;
      const idx = nextTargets.findIndex((item) => {
        const key = targetKeyOf(item);
        return key === matchKey || key === newKey;
      });
      if (idx >= 0) {
        nextTargets[idx] = newTarget;
        for (let i = nextTargets.length - 1; i >= 0; i -= 1) {
          if (i !== idx) {
            const key = targetKeyOf(nextTargets[i]);
            if (key === matchKey || key === newKey) nextTargets.splice(i, 1);
          }
        }
      } else {
        nextTargets.push(newTarget);
      }
    }
    mergedTargets = nextTargets;
  }

  const replacedModelIds = new Set<string>(patch.models.map((item) => item.id));
  if (singleReplaceId) replacedModelIds.add(singleReplaceId);

  const patchByKey = new Map<string, CaseModelRunResult>();
  for (const item of patch.results) {
    patchByKey.set(stepResultKey(item.caseId, item.modelId, item.contextLength), item);
  }

  const consumed = new Set<string>();
  const mergedResults: CaseModelRunResult[] = [];
  for (const item of existing.results) {
    if (replacedModelIds.has(item.modelId)) {
      const targetModelId = patch.models.length === 1 ? patch.models[0].id : item.modelId;
      const key = stepResultKey(item.caseId, targetModelId, item.contextLength);
      const replacement = patchByKey.get(key);
      if (replacement && !consumed.has(key)) {
        mergedResults.push(existing.cases.some((testCase) => testCase.id === item.caseId && testCase.kind === "visual")
          ? { ...replacement, visualAttempts: mergeVisualHistory(item, replacement) }
          : replacement);
        consumed.add(key);
      }
    } else {
      mergedResults.push(item);
    }
  }
  for (const item of patch.results) {
    const key = stepResultKey(item.caseId, item.modelId, item.contextLength);
    if (!consumed.has(key)) {
      mergedResults.push(item);
      consumed.add(key);
    }
  }

  const hasAborted = Boolean(patch.aborted) || mergedResults.some((item) => item.status === "aborted");
  const hasError = Boolean(patch.fatal) || mergedResults.some((item) => item.status === "error");
  const status: RunRecord["status"] = hasAborted ? "aborted" : hasError ? "error" : "completed";

  const mergedOverrideParams = mergeOverrideParams(existing.request.overrideParams, patch.overrideParams);
  const mergedRequest: StartRunRequest = {
    ...existing.request,
    modelIds: mergedModels.map((item) => item.id),
    targets: mergedTargets,
  };
  if (mergedOverrideParams !== undefined) {
    mergedRequest.overrideParams = mergedOverrideParams;
  } else {
    delete mergedRequest.overrideParams;
  }

  return {
    ...existing,
    status,
    request: mergedRequest,
    models: mergedModels,
    results: mergedResults,
  };
}
