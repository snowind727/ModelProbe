import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectLocalBaseUrl } from "../../../shared/modelCatalog";
import { providerEndpointFingerprint } from "./protocols";
import { summarizeRun } from "./runSummary";
import type {
  ModelConfig,
  ModelConfigView,
  RunRecord,
  RunSummary,
  TestCase,
} from "../../../shared/types";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "../../..");
export const DATA_DIR = path.join(REPO_ROOT, "data");
export const RUNS_DIR = path.join(DATA_DIR, "runs");
export const MODELS_FILE = path.join(DATA_DIR, "models.local.json");
export const MODELS_EXAMPLE = path.join(DATA_DIR, "models.example.json");
export const CASE_ORDER_FILE = path.join(DATA_DIR, "cases.order.json");
export const BUILTIN_DIR = path.join(REPO_ROOT, "cases", "builtin");
export const CUSTOM_DIR = path.join(REPO_ROOT, "cases", "custom");

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}$/;

export function assertSafeId(id: string): void {
  if (!SAFE_ID.test(id)) {
    throw new HttpError(400, "ID 只能包含字母、数字、点、下划线和短横线");
  }
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export async function ensureDataDirs(): Promise<void> {
  await ensureDir(DATA_DIR);
  await ensureDir(RUNS_DIR);
  await ensureDir(CUSTOM_DIR);
  try {
    await fs.access(MODELS_FILE);
  } catch {
    try {
      const example = await fs.readFile(MODELS_EXAMPLE, "utf8");
      await atomicWrite(MODELS_FILE, example.endsWith("\n") ? example : `${example}\n`);
    } catch {
      await atomicWrite(MODELS_FILE, "[]\n");
    }
  }
}

async function atomicWrite(file: string, content: string): Promise<void> {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, content, "utf8");
  await fs.rename(tmp, file);
}

export function maskApiKey(key?: string): string | undefined {
  if (!key) return undefined;
  const tail = key.slice(-4);
  return `sk-****${tail}`;
}

export function isMaskedPlaceholder(value: string, original?: string): boolean {
  if (value.includes("****")) return true;
  const masked = maskApiKey(original);
  return !!masked && value === masked;
}

export function toPublicModel(model: ModelConfig): ModelConfigView {
  return {
    ...model,
    apiKey: maskApiKey(model.apiKey),
    hasApiKey: !!model.apiKey,
    endpointFingerprint: providerEndpointFingerprint(model),
  };
}

const PRESET_VALUES = new Set(["omlx", "strata", "custom"]);

function guessPreset(baseUrl: string, preset?: string): ModelConfig["preset"] {
  if (preset && PRESET_VALUES.has(preset)) return preset as ModelConfig["preset"];
  if (/:47831(?:\/|$)/.test(baseUrl)) return "strata";
  return "custom";
}

/** 旧文件按单个模型存。同一地址收成一个提供商。 */
export function toProviders(raw: unknown[]): { providers: ModelConfig[]; changed: boolean } {
  const providers: ModelConfig[] = [];
  const seen = new Set<string>();
  let changed = false;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as ModelConfig;
    const baseUrl = String(row.baseUrl ?? "").replace(/\/+$/, "");
    if (!baseUrl) continue;
    if (row.modelId) changed = true;
    if (seen.has(baseUrl)) {
      changed = true;
      continue;
    }
    seen.add(baseUrl);
    const preset = guessPreset(baseUrl, row.preset);
    const fallbackName = preset === "omlx" ? "oMLX" : preset === "strata" ? "Strata" : row.name;
    let defaultParams = row.defaultParams;
    if (defaultParams?.timeoutSec === 180) {
      defaultParams = { ...defaultParams, timeoutSec: 0 };
      changed = true;
    }
    if (defaultParams?.temperature === 0.3) {
      const { temperature: _removed, ...rest } = defaultParams;
      defaultParams = Object.keys(rest).length ? rest : undefined;
      changed = true;
    }
    providers.push({
      id: row.id,
      name: row.modelId ? fallbackName : row.name || fallbackName,
      preset,
      isLocal: typeof row.isLocal === "boolean" ? row.isLocal : detectLocalBaseUrl(baseUrl),
      baseUrl,
      protocol: row.protocol,
      apiKey: row.apiKey,
      tags: row.tags,
      models: Array.isArray(row.models) ? row.models : undefined,
      defaultParams,
      createdAt: row.createdAt || new Date().toISOString(),
    });
  }
  return { providers, changed };
}

export async function readModels(): Promise<ModelConfig[]> {
  await ensureDataDirs();
  try {
    const raw = await fs.readFile(MODELS_FILE, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const { providers, changed } = toProviders(parsed);
    if (changed) await writeModels(providers);
    return providers;
  } catch {
    return [];
  }
}

export async function writeModels(models: ModelConfig[]): Promise<void> {
  await ensureDataDirs();
  await atomicWrite(MODELS_FILE, `${JSON.stringify(models, null, 2)}\n`);
}

async function readJsonDir(dir: string, builtin: boolean): Promise<TestCase[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const cases: TestCase[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    try {
      const raw = await fs.readFile(path.join(dir, name), "utf8");
      const parsed = JSON.parse(raw) as TestCase;
      if (!parsed?.id || !parsed.title || !parsed.kind) continue;
      cases.push({ ...parsed, builtin });
    } catch (err) {
      console.warn(`跳过无法解析的用例 ${name}:`, err);
    }
  }
  return cases;
}

export async function readCaseOrder(): Promise<string[]> {
  try {
    const raw = await fs.readFile(CASE_ORDER_FILE, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export async function writeCaseOrder(ids: string[]): Promise<void> {
  await ensureDataDirs();
  const unique = [...new Set(ids.map((id) => String(id).trim()).filter(Boolean))];
  await atomicWrite(CASE_ORDER_FILE, `${JSON.stringify(unique, null, 2)}\n`);
}

export async function readCases(): Promise<TestCase[]> {
  const [builtin, custom, order] = await Promise.all([
    readJsonDir(BUILTIN_DIR, true),
    readJsonDir(CUSTOM_DIR, false),
    readCaseOrder(),
  ]);
  const customIds = new Set(custom.map((item) => item.id));
  const all = [...builtin.filter((item) => !customIds.has(item.id)), ...custom];
  if (!order.length) return all;
  const rank = new Map(order.map((id, idx) => [id, idx]));
  return all
    .map((item, idx) => ({ item, idx, pos: rank.get(item.id) }))
    .sort((a, b) => {
      if (a.pos != null && b.pos != null) return a.pos - b.pos;
      if (a.pos != null) return -1;
      if (b.pos != null) return 1;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

export async function findCase(id: string): Promise<TestCase | null> {
  const all = await readCases();
  return all.find((item) => item.id === id) ?? null;
}

function customPath(id: string): string {
  assertSafeId(id);
  const file = path.join(CUSTOM_DIR, `${id}.json`);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(CUSTOM_DIR) + path.sep)) {
    throw new HttpError(400, "非法用例路径");
  }
  return resolved;
}

export async function customCaseExists(id: string): Promise<boolean> {
  try {
    await fs.access(customPath(id));
    return true;
  } catch {
    return false;
  }
}

export async function builtinCaseExists(id: string): Promise<boolean> {
  const builtin = await readJsonDir(BUILTIN_DIR, true);
  return builtin.some((item) => item.id === id);
}

export function stripBuiltin<T extends { builtin?: boolean }>(value: T): Omit<T, "builtin"> {
  const copy = { ...value };
  delete copy.builtin;
  return copy;
}

function builtinPath(id: string): string {
  assertSafeId(id);
  const file = path.join(BUILTIN_DIR, `${id}.json`);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(BUILTIN_DIR) + path.sep)) {
    throw new HttpError(400, "非法用例路径");
  }
  return resolved;
}

export async function writeBuiltinCase(testCase: TestCase): Promise<void> {
  const file = builtinPath(testCase.id);
  const payload = stripBuiltin(testCase);
  await atomicWrite(file, `${JSON.stringify(payload, null, 2)}\n`);
}

export async function writeCustomCase(testCase: TestCase): Promise<void> {
  const file = customPath(testCase.id);
  const payload = stripBuiltin(testCase);
  await atomicWrite(file, `${JSON.stringify(payload, null, 2)}\n`);
}

export async function deleteCustomCase(id: string): Promise<void> {
  const file = customPath(id);
  await fs.unlink(file);
}

export async function saveRun(run: RunRecord): Promise<void> {
  await ensureDataDirs();
  assertSafeId(run.id);
  await atomicWrite(path.join(RUNS_DIR, `${run.id}.json`), `${JSON.stringify(run, null, 2)}\n`);
}

export async function listRuns(): Promise<RunSummary[]> {
  await ensureDataDirs();
  let names: string[] = [];
  try {
    names = await fs.readdir(RUNS_DIR);
  } catch {
    return [];
  }
  const runs: RunSummary[] = [];
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    try {
      const raw = await fs.readFile(path.join(RUNS_DIR, name), "utf8");
      runs.push(summarizeRun(JSON.parse(raw) as RunRecord));
    } catch {
      /* 忽略损坏快照 */
    }
  }
  return runs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function getRun(id: string): Promise<RunRecord | null> {
  assertSafeId(id);
  try {
    const raw = await fs.readFile(path.join(RUNS_DIR, `${id}.json`), "utf8");
    return JSON.parse(raw) as RunRecord;
  } catch {
    return null;
  }
}

export async function deleteRun(id: string): Promise<void> {
  assertSafeId(id);
  await fs.unlink(path.join(RUNS_DIR, `${id}.json`));
}

export async function deleteRuns(ids: string[]): Promise<void> {
  await ensureDataDirs();
  for (const id of ids) {
    assertSafeId(id);
    await fs.unlink(path.join(RUNS_DIR, `${id}.json`)).catch(() => undefined);
  }
}

export async function clearRuns(): Promise<void> {
  await ensureDataDirs();
  let names: string[] = [];
  try {
    names = await fs.readdir(RUNS_DIR);
  } catch {
    return;
  }
  await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map((name) => fs.unlink(path.join(RUNS_DIR, name)).catch(() => undefined)),
  );
}
