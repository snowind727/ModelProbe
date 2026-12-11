import type { DiscoveredModel } from "./types";

export function normalizeProviderBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function mergeExistingModel(existing: DiscoveredModel, discovered: DiscoveredModel): DiscoveredModel {
  const merged: DiscoveredModel = {
    ...discovered,
    ...existing,
    name: existing.name.trim() ? existing.name : discovered.name,
  };
  if (merged.engine === undefined && discovered.engine !== undefined) {
    merged.engine = discovered.engine;
  }
  if (merged.contextWindow === undefined && discovered.contextWindow !== undefined) {
    merged.contextWindow = discovered.contextWindow;
  }
  if (merged.maxTokens === undefined && discovered.maxTokens !== undefined) {
    merged.maxTokens = discovered.maxTokens;
  }
  if (!merged.input?.length && discovered.input?.length) {
    merged.input = discovered.input;
  }
  if (merged.reasoningEnabled === undefined && discovered.reasoningEnabled !== undefined) {
    merged.reasoningEnabled = discovered.reasoningEnabled;
  }
  if (merged.reasoningEfforts === undefined && discovered.reasoningEfforts !== undefined) {
    merged.reasoningEfforts = discovered.reasoningEfforts;
  }
  return merged;
}

/**
 * 合并新拉取的模型目录：保留已有模型的自定义名称与配置（以及原有顺序），
 * 移除在本次目录中取消勾选的模型，并将新勾选的模型放在列表最前面。
 */
export function mergeCatalogModels(
  current: DiscoveredModel[],
  catalog: DiscoveredModel[],
  pickedIds: string[],
): DiscoveredModel[] {
  const catalogById = new Map(catalog.map((item) => [item.id, item]));
  const pickedSet = new Set(pickedIds);
  const retainedIds = new Set<string>();
  const retained: DiscoveredModel[] = [];

  for (const existing of current) {
    const discovered = catalogById.get(existing.id);
    if (!discovered) {
      retained.push(existing);
      retainedIds.add(existing.id);
      continue;
    }
    if (!pickedSet.has(existing.id)) continue;
    retained.push(mergeExistingModel(existing, discovered));
    retainedIds.add(existing.id);
  }

  const added = catalog.filter((item) => pickedSet.has(item.id) && !retainedIds.has(item.id));
  return [...added, ...retained];
}
