import type { DiscoveredModel, ModelConfig } from "./types";

export function normalizeProviderBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function parseIPv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

function isLocalIPv4([first, second, third, fourth]: [number, number, number, number]): boolean {
  if (first === 127) return true;
  if (first === 0 && second === 0 && third === 0 && fourth === 0) return true;
  if (first === 10) return true;
  if (first === 192 && second === 168) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  return false;
}

function isLoopbackIPv6(host: string): boolean {
  return host === "::1" || host === "0:0:0:0:0:0:0:1";
}

function isLocalHostname(host: string): boolean {
  if (host === "localhost" || host.endsWith(".local")) return true;
  const ipv4 = parseIPv4(host);
  if (ipv4) return isLocalIPv4(ipv4);
  return isLoopbackIPv6(host);
}

/** 根据服务地址判断本机/局域网服务，与提供商类型（preset）识别相互独立。 */
export function detectLocalBaseUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return isLocalHostname(host);
  } catch {
    const match = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(\[[^\]]+\]|[^/:?#]+)/i.exec(trimmed);
    if (!match) return false;
    return isLocalHostname(match[1].toLowerCase().replace(/^\[|\]$/g, ""));
  }
}

/** 仅识别明确设置为 oMLX 且走 OpenAI 兼容 /v1/chat/completions 的提供商。 */
export function isOmlxProvider(
  provider: Pick<ModelConfig, "preset" | "protocol">,
): boolean {
  return provider.preset === "omlx" &&
    (provider.protocol ?? "openai-completions") === "openai-completions";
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
