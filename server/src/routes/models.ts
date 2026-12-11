import { Router } from "express";
import type { ApiProtocol, DiscoveredModel, InferenceEngine, ModelConfig, ProviderPreset, ReasoningLevel } from "../../../shared/types";
import { INFERENCE_ENGINES } from "../../../shared/constants";
import { normalizeProviderBaseUrl } from "../../../shared/modelCatalog";
import { discoverModels, pingModel } from "../services/llmRunner";
import {
  HttpError,
  isMaskedPlaceholder,
  readModels,
  toPublicModel,
  writeModels,
} from "../services/storage";

const PRESETS = new Set<ProviderPreset>(["omlx", "strata", "custom"]);

function resolveApiKey(baseUrl: string, value: unknown, saved?: ModelConfig): string | undefined {
  const explicitKey = typeof value === "string" ? value.trim() : "";
  if (explicitKey && !isMaskedPlaceholder(explicitKey)) return explicitKey;
  if (!saved?.apiKey) return undefined;
  if (normalizeProviderBaseUrl(saved.baseUrl) !== normalizeProviderBaseUrl(baseUrl)) {
    throw new HttpError(400, "API 地址已变更，请填写新地址的 API 密钥");
  }
  return saved.apiKey;
}

function asModelBody(body: Partial<ModelConfig>, id: string, createdAt: string, current?: ModelConfig): ModelConfig {
  const name = String(body.name ?? "").trim();
  const baseUrl = String(body.baseUrl ?? "").trim();
  const modelId = String(body.modelId ?? "").trim();
  const preset = body.preset;
  if (!name || !baseUrl) throw new HttpError(400, "名称和 Base URL 都不能为空");
  if (!preset || !PRESETS.has(preset)) throw new HttpError(400, "不支持的预设类型");
  const isLocal = !!body.isLocal;
  const models = normalizeCatalog(body.models, isLocal);
  const protocol = normalizeProtocol(body.protocol);
  const temperature = optionalNum(body.defaultParams?.temperature);
  const maxTokens = optionalTokenLimit(body.defaultParams?.maxTokens);
  const timeoutSec = optionalNum(body.defaultParams?.timeoutSec);
  const defaultParams: ModelConfig["defaultParams"] = {
    ...(temperature != null ? { temperature } : {}),
    ...(maxTokens != null ? { maxTokens } : {}),
    ...(timeoutSec != null && timeoutSec > 0 ? { timeoutSec } : {}),
  };
  return {
    id,
    name,
    preset,
    isLocal,
    baseUrl,
    protocol,
    apiKey: resolveApiKey(baseUrl, body.apiKey, current),
    modelId: modelId || undefined,
    models,
    tags: Array.isArray(body.tags) ? body.tags.map(String).filter(Boolean) : [],
    ...(Object.keys(defaultParams).length ? { defaultParams } : {}),
    createdAt,
  };
}

const PROTOCOLS = new Set<ApiProtocol>(["openai-completions", "openai-responses", "anthropic-messages", "gemini"]);

function normalizeProtocol(value: unknown): ApiProtocol {
  return typeof value === "string" && PROTOCOLS.has(value as ApiProtocol) ? value as ApiProtocol : "openai-completions";
}

function normalizeLevel(value: unknown): ReasoningLevel | null {
  if (typeof value === "string" && value.trim()) return { level: value.trim(), apiValue: value.trim() };
  if (!value || typeof value !== "object") return null;
  const level = String((value as ReasoningLevel).level ?? "").trim();
  if (!level) return null;
  const apiValue = String((value as ReasoningLevel).apiValue ?? level).trim() || level;
  return { level, apiValue };
}

function normalizeCatalog(value: DiscoveredModel[] | undefined, isLocal: boolean): DiscoveredModel[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item) => {
    if (!item || typeof item.id !== "string" || !item.id.trim()) return [];
    const input = Array.isArray(item.input)
      ? item.input.filter((kind): kind is "text" | "image" => kind === "text" || kind === "image")
      : ["text" as const];
    const efforts = Array.isArray(item.reasoningEfforts)
      ? item.reasoningEfforts.flatMap((level) => {
          const normalized = normalizeLevel(level);
          return normalized ? [normalized] : [];
        })
      : undefined;
    const engine = isLocal && INFERENCE_ENGINES.some((entry) => entry.id === item.engine) ? item.engine as InferenceEngine : undefined;
    return [{
      id: item.id.trim(),
      name: String(item.name || item.id).trim(),
      contextWindow: optionalTokenLimit(item.contextWindow),
      maxTokens: optionalTokenLimit(item.maxTokens),
      input: input.length ? input : ["text"],
      reasoningEnabled: !!item.reasoningEnabled,
      reasoningEfforts: efforts,
      engine,
    }];
  });
}

function optionalTokenLimit(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new HttpError(400, "上下文窗口和输出 token 上限必须是正整数，或留空以跟随推理引擎");
  }
  return value;
}

function optionalNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

const modelDependencies = { readModels, writeModels, discoverModels, pingModel };

export function createModelsRouter(overrides: Partial<typeof modelDependencies> = {}) {
  const { readModels, writeModels, discoverModels, pingModel } = { ...modelDependencies, ...overrides };
  const modelsRouter = Router();

  modelsRouter.get("/", async (_req, res, next) => {
    try {
      const models = await readModels();
      res.json(models.map(toPublicModel));
    } catch (err) {
      next(err);
    }
  });

  modelsRouter.post("/discover", async (req, res, next) => {
    try {
      const baseUrl = normalizeProviderBaseUrl(String(req.body?.baseUrl ?? ""));
      if (!baseUrl) throw new HttpError(400, "请先填写 Base URL");
      const modelConfigId = req.body?.modelConfigId;
      const saved = typeof modelConfigId === "string"
        ? (await readModels()).find((item) => item.id === modelConfigId)
        : undefined;
      const key = resolveApiKey(baseUrl, req.body?.apiKey, saved);
      const preset = typeof req.body?.preset === "string" ? req.body.preset : undefined;
      const ids = await discoverModels(baseUrl, key, preset);
      res.json({ models: ids });
    } catch (err) {
      next(err instanceof HttpError ? err : new HttpError(502, err instanceof Error ? err.message : String(err)));
    }
  });

  modelsRouter.post("/", async (req, res, next) => {
    try {
      const models = await readModels();
      const requested = String(req.body?.id ?? "").trim();
      const id = /^[a-z][a-z0-9-]{0,48}$/.test(requested)
        ? requested
        : `provider-${Date.now().toString(36)}`;
      if (models.some((item) => item.id === id)) throw new HttpError(409, "Provider ID 已存在");
      const created = asModelBody(req.body, id, new Date().toISOString());
      models.push(created);
      await writeModels(models);
      res.status(201).json(toPublicModel(created));
    } catch (err) {
      next(err);
    }
  });

  modelsRouter.post("/:id/ping", async (req, res, next) => {
    try {
      const models = await readModels();
      const model = models.find((item) => item.id === req.params.id);
      if (!model) throw new HttpError(404, "模型不存在");
      const result = await pingModel(model);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  modelsRouter.put("/:id", async (req, res, next) => {
    try {
      const models = await readModels();
      const index = models.findIndex((item) => item.id === req.params.id);
      if (index < 0) throw new HttpError(404, "模型不存在");
      const current = models[index];
      const nextModel = asModelBody(
        { ...current, ...req.body, apiKey: req.body?.apiKey, defaultParams: { ...current.defaultParams, ...req.body?.defaultParams } },
        current.id,
        current.createdAt,
        current,
      );
      models[index] = nextModel;
      await writeModels(models);
      res.json(toPublicModel(nextModel));
    } catch (err) {
      next(err);
    }
  });

  modelsRouter.delete("/:id", async (req, res, next) => {
    try {
      const models = await readModels();
      const nextModels = models.filter((item) => item.id !== req.params.id);
      if (nextModels.length === models.length) throw new HttpError(404, "模型不存在");
      await writeModels(nextModels);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return modelsRouter;
}

export const modelsRouter = createModelsRouter();
