import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { InferenceEngine } from "../../../shared/types";
import { findListenerPids, parseLocalPort } from "./processMemory";

const execFileAsync = promisify(execFile);

export interface ModelEngineHint {
  id?: string;
  owned_by?: string;
  engine?: string | null;
  external_engine?: string | null;
  backend?: string | null;
  runtime?: string | null;
  inference_engine?: string | null;
  quant?: string | null;
  model_format?: string | null;
  model_path?: string | null;
  source_path?: string | null;
}

const MODEL_PATH_FLAGS = new Set([
  "--model",
  "--model-path",
  "--models-dir",
  "--model-dir",
  "--weights",
  "--hf-repo",
  "--path",
]);

/** 将常见的引擎/服务标识归一化为支持的 InferenceEngine。 */
export function normalizeEngineName(raw?: string | null): InferenceEngine | undefined {
  if (!raw) return undefined;
  const text = raw.trim().toLowerCase();
  if (!text) return undefined;
  if (/(?:^|[\s/_.-])splash(?:$|[\s/_.-]|server)/.test(text)) return "splash";
  if (/(?:^|[\s/_.-])strata(?:$|[\s/_.-]|server)/.test(text)) return "strata";
  if (/llama(?:[\s._-]?cpp|[\s._-]?server)/.test(text)) return "llama.cpp";
  if (/(?:^|[\s/_.-])o?mlx(?:$|[\s/_.-]|server)/.test(text)) return "mlx";
  return undefined;
}

function isGgufModel(item: ModelEngineHint): boolean {
  if (item.model_format?.trim().toLowerCase() === "gguf") return true;
  if (item.source_path && /\.gguf$/i.test(item.source_path.trim())) return true;
  if (item.model_path && /\.gguf$/i.test(item.model_path.trim())) return true;
  return false;
}

/** 1a. 从单个模型对象的接口字段识别引擎。 */
export function detectEngineFromModelItem(
  item: ModelEngineHint,
  options?: { isOmlx?: boolean },
): InferenceEngine | undefined {
  for (const field of [item.external_engine, item.engine, item.backend, item.runtime, item.inference_engine]) {
    const detected = normalizeEngineName(field);
    if (detected) return detected;
  }
  const owner = item.owned_by?.trim().toLowerCase();
  if (owner === "unsloth-studio") {
    if (typeof item.quant === "string" && item.quant.trim().length > 0) return "llama.cpp";
    if (item.id && /(?:^|[\s/_.-])mlx(?:$|[\s/_.-])/i.test(item.id)) return "mlx";
    return undefined;
  }
  if ((options?.isOmlx || owner === "omlx") && isGgufModel(item)) {
    return "splash";
  }
  return normalizeEngineName(item.owned_by);
}

/** 1b. 从 HTTP 响应头识别服务端默认引擎。 */
export function detectEngineFromHeaders(headers?: Headers | Record<string, string | null | undefined>): InferenceEngine | undefined {
  if (!headers) return undefined;
  const read = (name: string): string | null | undefined =>
    headers instanceof Headers ? headers.get(name) : headers[name] ?? headers[name.toLowerCase()];
  for (const name of ["x-inference-engine", "x-engine", "x-backend", "server", "x-powered-by"]) {
    const detected = normalizeEngineName(read(name));
    if (detected) return detected;
  }
  return undefined;
}

/** 2. 从本机监听进程命令行识别引擎（跳过模型路径参数，避免被目录名误导）。 */
export function detectEngineFromProcessCommand(commandLine: string): InferenceEngine | undefined {
  const tokens = commandLine.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const lower = token.toLowerCase();
    if (MODEL_PATH_FLAGS.has(lower)) {
      i++;
      continue;
    }
    const eqIndex = lower.indexOf("=");
    if (eqIndex > 0 && MODEL_PATH_FLAGS.has(lower.slice(0, eqIndex))) {
      continue;
    }
    const detected = normalizeEngineName(token);
    if (detected) return detected;
  }
  return undefined;
}

export async function detectEngineFromLocalPort(baseUrl: string): Promise<InferenceEngine | undefined> {
  const port = parseLocalPort(baseUrl);
  if (!port) return undefined;
  const pids = await findListenerPids(port);
  if (!pids.length) return undefined;
  try {
    const { stdout } = await execFileAsync(
      "ps",
      ["-p", pids.join(","), "-o", "args="],
      { timeout: 2000, maxBuffer: 1024 * 1024 },
    );
    for (const line of stdout.split("\n")) {
      const detected = detectEngineFromProcessCommand(line);
      if (detected) return detected;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** 3. 默认端口与预设兜底。 */
export function detectEngineFromEndpoint(baseUrl: string, preset?: string): InferenceEngine | undefined {
  if (preset === "strata" || /:47831(?:\/|$)/.test(baseUrl)) return "strata";
  if (preset === "omlx") return "mlx";
  return undefined;
}
