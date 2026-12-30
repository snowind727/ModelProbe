import type { Request, Response } from "express";
import { Router } from "express";
import { CHAT_CASE_ID, DEFAULT_CONTEXT_LENGTHS, MAX_RUN_ATTACHMENTS } from "../../../shared/constants";
import { isOmlxProvider } from "../../../shared/modelCatalog";
import { ChatSessions, prepareChat } from "../services/chatSession";
import type { CaseModelRunResult, InferenceEngine, ModelConfig, RunAttachment, RunRecord, RunStreamEvent, RunTarget, StartRunRequest, TestCase } from "../../../shared/types";
import { buildContextMessages } from "../services/contextPrompt";
import { averageMetrics, isAbortError, runChat, warmupModel, type RunChatOptions } from "../services/llmRunner";
import { runVisualGeneration } from "../services/visualGeneration";
import { parseVisualRetry, prepareVisualRetry, runVisualRetry } from "../services/visualRetry";
import { mergeOverrideParams, mergeRunRecord, normalizeOverrideParams, targetKeyOf } from "../services/runMerge";
import { snapshotVisualAttempt, visualHistory } from "../../../shared/visualHistory";
import { isSameVisualRetryProvider } from "../../../shared/visualRetry";
import { executePlan } from "../services/scheduler";
import { providerEndpointFingerprint } from "../services/protocols";
import { resolveCaseTokenLimits, resolveThinkingBudget } from "../services/tokenBudget";
import {
  HttpError,
  clearRuns,
  deleteRun,
  deleteRuns,
  findCase,
  getRun,
  listRuns,
  readModels,
  saveRun,
} from "../services/storage";

interface RunStep {
  stepKey: string;
  testCase: TestCase;
  contextLength?: number;
}

const activeRuns = new Map<string, Map<string, AbortController>>();

function pickNumber(values: Array<number | undefined>): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function send(res: Response, event: RunStreamEvent) {
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function stepKeyOf(caseId: string, contextLength?: number): string {
  return contextLength != null ? `${caseId}@${contextLength}` : caseId;
}

function cellKeyOf(stepKey: string, modelId: string): string {
  return `${stepKey}::${modelId}`;
}

function emptyResult(testCase: TestCase, modelId: string, modelName: string, contextLength?: number): CaseModelRunResult {
  return {
    caseId: testCase.id,
    contextLength,
    modelId,
    modelName,
    status: "pending",
    thinkingText: "",
    answerText: "",
    rawContent: "",
  };
}

function sanitizeLengths(input: unknown): number[] | undefined {
  if (!Array.isArray(input) || !input.length) return undefined;
  const list = [...new Set(
    input
      .map((item) => Math.round(Number(item)))
      .filter((num) => Number.isFinite(num) && num >= 256 && num <= 262144),
  )].sort((a, b) => a - b);
  return list.length ? list : undefined;
}

function sanitizeAttachments(input: unknown): RunAttachment[] | undefined {
  if (!Array.isArray(input) || !input.length) return undefined;
  const list: RunAttachment[] = [];
  for (const raw of input.slice(0, MAX_RUN_ATTACHMENTS)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<RunAttachment>;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const base64 = typeof item.base64 === "string" ? item.base64.replace(/^data:[^;]+;base64,/, "").trim() : "";
    if (!name || !base64) continue;
    const mimeType = typeof item.mimeType === "string" && item.mimeType.trim() ? item.mimeType.trim() : "application/octet-stream";
    const size = typeof item.size === "number" && Number.isFinite(item.size) ? Math.max(0, Math.round(item.size)) : 0;
    list.push({ name, mimeType, size, base64 });
  }
  return list.length ? list : undefined;
}

function buildDocumentMessages(messages: TestCase["messages"]): TestCase["messages"] {
  const docPrompt = "请直接根据附带的文档内容，给出 200～500 字的中文总结分析，不做其他多余说明。";
  const hasPlaceholder = messages.some((msg) => msg.content.includes("{{CONTEXT}}"));
  if (!hasPlaceholder) return messages;
  return messages.map((msg) =>
    msg.content.includes("{{CONTEXT}}") ? { ...msg, content: docPrompt } : msg,
  );
}

function resolveTargetModels(targets: RunTarget[], allModels: ModelConfig[]) {
  const efforts = new Map<string, string>();
  const reasoningOff = new Map<string, boolean>();
  const engines = new Map<string, InferenceEngine | undefined>();
  const contextWindows = new Map<string, number>();
  const models = targets.map((target) => {
    if (target.cardId != null && (typeof target.cardId !== "string" || !/^card-[a-z0-9-]{1,80}$/.test(target.cardId))) {
      throw new HttpError(400, "卡片标识不合法");
    }
    const provider = allModels.find((item) => item.id === target.providerId);
    if (!provider) throw new HttpError(404, `提供商不存在: ${target.providerId}`);
    if (!target.modelId) throw new HttpError(400, "请选择模型");
    const catalog = provider.models?.find((item) => item.id === target.modelId);
    const level = catalog?.reasoningEfforts?.find((item) => item.level === target.reasoningEffort);
    const key = targetKeyOf(target);
    const off = target.reasoningEffort === "off" || level?.level === "off";
    if (off) {
      reasoningOff.set(key, true);
      if (level?.apiValue) efforts.set(key, level.apiValue);
    } else if (level?.apiValue || target.reasoningEffort) {
      efforts.set(key, level?.apiValue || target.reasoningEffort || "");
    }
    if (catalog?.engine) engines.set(key, catalog.engine);
    if (catalog?.contextWindow != null) contextWindows.set(key, catalog.contextWindow);
    return {
      ...provider,
      id: key,
      protocol: provider.protocol ?? "openai-completions",
      modelId: target.modelId,
      name: target.label || `${provider.name} · ${target.modelId}`,
      defaultParams: {
        ...provider.defaultParams,
        maxTokens: catalog?.maxTokens ?? provider.defaultParams?.maxTokens,
      },
    };
  });
  if (new Set(models.map((model) => model.id)).size !== models.length) throw new HttpError(400, "卡片标识不能重复");
  return { models, efforts, reasoningOff, engines, contextWindows };
}

interface RunDependencies {
  readModels: typeof readModels;
  findCase: typeof findCase;
  getRun: typeof getRun;
  saveRun: typeof saveRun;
  deleteRun: typeof deleteRun;
  deleteRuns: typeof deleteRuns;
  clearRuns: typeof clearRuns;
  runChat: typeof runChat;
  warmupModel: typeof warmupModel;
}

const defaultDependencies: RunDependencies = { readModels, findCase, getRun, saveRun, deleteRun, deleteRuns, clearRuns, runChat, warmupModel };

async function handleStream(req: Request, res: Response, dependencies: RunDependencies, chats: ChatSessions, abort: AbortController) {
  const { readModels, findCase, getRun, saveRun, runChat, warmupModel } = dependencies;
  const body = req.body as Partial<StartRunRequest>;
  const caseIds = Array.isArray(body.caseIds) ? body.caseIds.map(String) : [];
  const modelIds = Array.isArray(body.modelIds) ? body.modelIds.map(String) : [];
  const targets = Array.isArray(body.targets) ? body.targets : [];
  const boardTargets =
    Array.isArray(body.boardTargets) && body.boardTargets.length > 0
      ? body.boardTargets
      : undefined;
  const mergeRunId = typeof body.mergeRunId === "string" && body.mergeRunId.trim() ? body.mergeRunId.trim() : undefined;
  const replaceModelId =
    typeof body.replaceModelId === "string" && body.replaceModelId.trim() ? body.replaceModelId.trim() : undefined;
  const overrideLengths = sanitizeLengths(body.contextLengths);
  const attachments = sanitizeAttachments(body.attachments);
  const hasAttachments = !!(attachments && attachments.length > 0);
  const executionMode =
    body.executionMode === "sequential"
      ? "sequential"
      : body.executionMode === "parallel"
        ? "parallel"
        : body.executionMode === "manual"
          ? "manual"
          : null;
  const repeatCount = body.repeatCount != null && Number.isInteger(body.repeatCount) && body.repeatCount >= 1 && body.repeatCount <= 5
    ? body.repeatCount : null;
  if (!executionMode || !repeatCount) throw new HttpError(400, "运行参数不合法");
  const hasOverrideParams =
    body.overrideParams != null && typeof body.overrideParams === "object" && !Array.isArray(body.overrideParams);
  const rawThinkingRatio = hasOverrideParams ? body.overrideParams?.thinkingBudgetRatio : undefined;
  let thinkingBudgetRatio: number | undefined;
  if (rawThinkingRatio != null) {
    if (typeof rawThinkingRatio !== "number" || !Number.isFinite(rawThinkingRatio) || rawThinkingRatio <= 0 || rawThinkingRatio >= 1) {
      throw new HttpError(400, "思考占比上限必须在 1%～99% 之间");
    }
    thinkingBudgetRatio = rawThinkingRatio;
  }
  if (!caseIds.length) throw new HttpError(400, "请至少选择一个用例");
  const sourceRecord = mergeRunId ? await getRun(mergeRunId) : undefined;
  if (sourceRecord?.chatSeed) throw new HttpError(400, "请通过「继续对比」更新回答记录");
  const patchOverrideParams = hasOverrideParams ? body.overrideParams : undefined;
  const effectiveOverrideParams = sourceRecord
    ? mergeOverrideParams(sourceRecord.request.overrideParams, patchOverrideParams)
    : normalizeOverrideParams(patchOverrideParams);
  thinkingBudgetRatio = effectiveOverrideParams?.thinkingBudgetRatio;
  let visualRetry: ReturnType<typeof parseVisualRetry> | undefined;
  if (body.visualRetry != null) {
    try { visualRetry = parseVisualRetry(body.visualRetry); }
    catch (error) { throw new HttpError(400, (error as Error).message); }
    if (!sourceRecord || repeatCount !== 1 || caseIds.length !== 1) throw new HttpError(400, "重试需要原始运行记录，且每次仅处理一个画面结果");
  }

  const allModels = await readModels();
  let efforts = new Map<string, string>();
  let reasoningOff = new Map<string, boolean>();
  let engines = new Map<string, InferenceEngine | undefined>();
  let contextWindows = new Map<string, number>();
  let models: ModelConfig[];
  if (targets.length) {
    if (targets.length > 4) throw new HttpError(400, "同屏最多对比 4 个模型");
    const resolved = resolveTargetModels(targets, allModels);
    models = resolved.models;
    efforts = resolved.efforts;
    reasoningOff = resolved.reasoningOff;
    engines = resolved.engines;
    contextWindows = resolved.contextWindows;
  } else if (modelIds.length) {
    if (modelIds.length > 4) throw new HttpError(400, "同屏最多对比 4 个模型");
    models = modelIds.map((id) => {
      const found = allModels.find((item) => item.id === id);
      if (!found) throw new HttpError(404, `模型不存在: ${id}`);
      if (!found.modelId) throw new HttpError(400, "这个提供商还没有选定模型");
      return found;
    });
  } else {
    throw new HttpError(400, "请至少选择一个模型");
  }

  const cases: TestCase[] = [];
  for (const id of caseIds) {
    const found = await findCase(id);
    if (!found) throw new HttpError(404, `用例不存在: ${id}`);
    cases.push(found);
  }

  if (thinkingBudgetRatio != null) {
    for (const testCase of cases) {
      for (const model of models) {
        if (!isOmlxProvider(model) || reasoningOff.get(model.id)) continue;
        const { maxTokens } = resolveCaseTokenLimits(testCase, {
          contextWindow: contextWindows.get(model.id),
          maxTokens: model.defaultParams?.maxTokens,
        });
        try {
          resolveThinkingBudget({ maxTokens, ratio: thinkingBudgetRatio });
        } catch (error) {
          throw new HttpError(400, (error as Error).message);
        }
      }
    }
  }

  let chat: ReturnType<typeof prepareChat> | undefined;
  if (cases.some(item => item.id === CHAT_CASE_ID && item.kind === "text")) {
    if (!body.chat || cases.length !== 1 || targets.length !== 1 || repeatCount !== 1 ||
        mergeRunId || boardTargets) {
      throw new HttpError(400, "每个回答请求对应一张卡片和一条消息");
    }
    if (body.attachments != null && (!Array.isArray(body.attachments) || body.attachments.length !== (attachments?.length ?? 0))) {
      throw new HttpError(400, `附件不能为空，每次最多上传 ${MAX_RUN_ATTACHMENTS} 个文件`);
    }
    if (body.chat.endpointFingerprint !== providerEndpointFingerprint(models[0])) {
      throw new HttpError(409, "模型服务地址已变化，请刷新后重新选择模型");
    }
    const id = body.chat.sessionId ?? body.chat.comparisonId;
    chat = prepareChat(body.chat, cases[0], id ? await getRun(id) : null, targets[0], attachments);
  } else if (body.chat) {
    throw new HttpError(400, "该用例不支持可读性对比");
  }

  const visualDestinations = cases.some((testCase) => testCase.kind === "visual") ? models.map((model, index) => ({
    providerId: targets[index]?.providerId ?? model.id,
    modelId: model.modelId!,
    endpointFingerprint: providerEndpointFingerprint(model),
  })) : [];
  let retryContext: ReturnType<typeof prepareVisualRetry> | undefined;
  if (visualRetry) {
    if (models.length !== 1 || cases[0].kind !== "visual") throw new HttpError(400, "重试仅支持单个画面用例和单个模型");
    const history = sourceRecord!.results.filter((result) => result.caseId === cases[0].id).flatMap(visualHistory);
    const source = history.find((attempt) => attempt.id === visualRetry.sourceAttemptId);
    if (!source) throw new HttpError(404, "找不到所选原始结果，请重新选择运行记录");
    const destination = visualDestinations[0];
    if (!isSameVisualRetryProvider(visualRetry.destination, destination) || visualRetry.destination.modelId !== destination.modelId) {
      throw new HttpError(409, "重试接收方已变更，请刷新模型配置后重新确认");
    }
    if (!isSameVisualRetryProvider(source.visualDestination, destination) && !visualRetry.allowDestinationChange) {
      throw new HttpError(409, "原始服务地址有变更或无法确认，请确认后再发送历史结果");
    }
    try { retryContext = prepareVisualRetry(cases[0], source, history, visualRetry); }
    catch (error) { throw new HttpError(400, (error as Error).message); }
  }

  const steps: RunStep[] = [];
  const resolvedCaseLengths = new Map<string, number[]>();
  for (const testCase of cases) {
    if (testCase.kind === "context-speed") {
      if (hasAttachments) {
        steps.push({ stepKey: stepKeyOf(testCase.id), testCase });
      } else {
        const lengths = overrideLengths ?? testCase.contextLengths ?? DEFAULT_CONTEXT_LENGTHS;
        resolvedCaseLengths.set(testCase.id, lengths);
        for (const length of lengths) {
          steps.push({ stepKey: stepKeyOf(testCase.id, length), testCase, contextLength: length });
        }
      }
    } else {
      steps.push({ stepKey: stepKeyOf(testCase.id), testCase });
    }
  }
  const stepByKey = new Map(steps.map((step) => [step.stepKey, step]));

  const requestRepeatCount = cases.some((testCase) => testCase.kind === "context-speed" || testCase.kind === "visual") ? repeatCount : 1;
  const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const request: StartRunRequest = {
    caseIds,
    modelIds: models.map((model) => model.id),
    targets: targets.length ? targets : undefined,
    contextLengths: overrideLengths,
    executionMode,
    warmup: !!body.warmup,
    repeatCount: requestRepeatCount,
    overrideParams: effectiveOverrideParams,
    visualRetry,
  };

  const results = new Map<string, CaseModelRunResult>();
  for (const step of steps) {
    for (const [index, model] of models.entries()) {
      results.set(cellKeyOf(step.stepKey, model.id), {
        ...emptyResult(step.testCase, model.id, model.name, step.contextLength),
        ...(step.testCase.kind === "visual" ? {
          originalMessages: retryContext?.originalMessages ?? step.testCase.messages.map((message) => ({ ...message })),
          visualDestination: visualDestinations[index],
          visualRetry: retryContext?.metadata,
        } : {}),
      });
    }
  }

  if (res.destroyed) return;
  if (abort.signal.aborted) throw new HttpError(409, "会话已删除，请新建对比");
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  req.socket?.setNoDelay(true);
  res.flushHeaders();

  const keepalive = setInterval(() => {
    if (!res.writableEnded) res.write(": keepalive\n\n");
  }, 15_000);
  const stop = () => {
    clearInterval(keepalive);
    if (!res.writableEnded) abort.abort();
  };
  req.on("aborted", stop);
  res.on("close", stop);

  send(res, { type: "hello", runId });
  let fatal: string | undefined;
  const warmupFailed = new Set<string>();
  const stoppedModels = new Set<string>();
  const modelAborts = new Map<string, AbortController>(models.map((model) => [model.id, new AbortController()]));
  activeRuns.set(runId, modelAborts);
  const signalForModel = (modelId: string) => {
    const controller = modelAborts.get(modelId);
    return controller ? AbortSignal.any([abort.signal, controller.signal]) : abort.signal;
  };

  try {
    await executePlan({
      mode: executionMode === "parallel" ? "parallel" : "sequential",
      warmup: !!body.warmup,
      modelIds: models.map((model) => model.id),
      caseIds: steps.map((step) => step.stepKey),
      signal: abort.signal,
      onWarmup: async (modelId) => {
        if (stoppedModels.has(modelId)) return;
        const model = models.find((item) => item.id === modelId)!;
        for (const step of steps) {
          const cell = results.get(cellKeyOf(step.stepKey, modelId))!;
          cell.status = "warming_up";
          send(res, {
            type: "status",
            caseId: step.testCase.id,
            contextLength: step.contextLength,
            modelId,
            modelName: model.name,
            status: "warming_up",
          });
        }
        try {
          await warmupModel(model, signalForModel(modelId));
        } catch (err) {
          if (abort.signal.aborted) throw err;
          if (modelAborts.get(modelId)?.signal.aborted || isAbortError(err)) {
            stoppedModels.add(modelId);
            for (const step of steps) {
              const cell = results.get(cellKeyOf(step.stepKey, modelId))!;
              cell.status = "aborted";
              results.set(cellKeyOf(step.stepKey, modelId), { ...cell });
              send(res, {
                type: "status",
                caseId: step.testCase.id,
                contextLength: step.contextLength,
                modelId,
                modelName: model.name,
                status: "aborted",
              });
            }
            return;
          }
          const message = err instanceof Error ? err.message : String(err);
          warmupFailed.add(modelId);
          for (const step of steps) {
            const cell = results.get(cellKeyOf(step.stepKey, modelId))!;
            cell.status = "error";
            cell.errorMessage = message;
            send(res, {
              type: "status",
              caseId: step.testCase.id,
              contextLength: step.contextLength,
              modelId,
              modelName: model.name,
              status: "error",
              errorMessage: message,
            });
          }
        }
      },
      onCell: async (modelId, stepKey) => {
        if (warmupFailed.has(modelId) || stoppedModels.has(modelId)) return;
        const model = models.find((item) => item.id === modelId)!;
        const step = stepByKey.get(stepKey)!;
        const { testCase, contextLength } = step;
        const cell = results.get(cellKeyOf(stepKey, modelId))!;
        const temperature = pickNumber([
          effectiveOverrideParams?.temperature,
          model.defaultParams?.temperature,
        ]);
        const { contextWindow, maxTokens } = resolveCaseTokenLimits(testCase, {
          contextWindow: contextWindows.get(modelId),
          maxTokens: model.defaultParams?.maxTokens,
        });
        const thinkingBudget =
          isOmlxProvider(model) && !reasoningOff.get(modelId) && thinkingBudgetRatio != null
            ? resolveThinkingBudget({ maxTokens, ratio: thinkingBudgetRatio })
            : undefined;
        const visual = testCase.kind === "visual";
        const cellRepeatCount = testCase.kind === "context-speed" || visual ? repeatCount : 1;
        const repeats = [];
        let last: Awaited<ReturnType<typeof runChat>> | null = null;
        const modelSignal = signalForModel(modelId);
        let attemptId: string | undefined;
        let startedAt: string | undefined;
        if (visual) cell.visualAttempts = [];
        const publishVisualAttempt = () => {
          if (!visual || !attemptId) return;
          const snapshot = snapshotVisualAttempt(cell, attemptId, startedAt, new Date().toISOString());
          cell.visualAttempts = [...(cell.visualAttempts ?? []).filter((item) => item.id !== attemptId), snapshot];
          results.set(cellKeyOf(stepKey, modelId), { ...cell });
          send(res, { type: "result", result: { ...cell } });
        };
        try {
          for (let attempt = 1; attempt <= cellRepeatCount; attempt += 1) {
            attemptId = undefined;
            if (abort.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
            if (modelAborts.get(modelId)?.signal.aborted) {
              stoppedModels.add(modelId);
              return;
            }
            cell.status = "running";
            cell.thinkingText = "";
            cell.answerText = "";
            cell.rawContent = "";
            cell.stages = undefined;
            cell.activeStage = undefined;
            cell.errorMessage = undefined;
            cell.metrics = undefined;
            attemptId = `${runId}:${stepKey}:${modelId}:${attempt}`;
            startedAt = new Date().toISOString();
            send(res, { type: "clear", caseId: testCase.id, contextLength, modelId });
            send(res, {
              type: "status",
              caseId: testCase.id,
              contextLength,
              modelId,
              modelName: model.name,
              status: "running",
              attempt,
              repeatCount: cellRepeatCount,
            });
            const messages =
              testCase.kind === "context-speed"
                ? hasAttachments
                  ? buildDocumentMessages(testCase.messages)
                  : contextLength
                    ? buildContextMessages(testCase.messages, contextLength)
                    : testCase.messages
                : chat?.messages ?? retryContext?.messages ?? testCase.messages;
            const chatOptions: RunChatOptions = {
              model,
              messages,
              attachments: chat ? chat.attachments : attachments,
              temperature,
              contextWindow,
              maxTokens,
              thinkingBudget,
              reasoningEffort: efforts.get(model.id),
              reasoningOff: reasoningOff.get(model.id),
              timeoutSec: model.defaultParams?.timeoutSec ?? 0,
              signal: modelSignal,
              returnPartialOnAbort: true,
              onFirstToken: (ttftMs) => {
                send(res, { type: "ttft", caseId: testCase.id, contextLength, modelId, ttftMs });
              },
              onMetrics: (metrics, stageMetrics) => {
                if (visual) cell.metrics = metrics;
                send(res, { type: "metrics", caseId: testCase.id, contextLength, modelId, metrics, stageMetrics });
              },
              onDelta: (delta) => {
                if (delta.thinking) {
                  cell.thinkingText += delta.thinking;
                  send(res, { type: "delta", caseId: testCase.id, contextLength, modelId, channel: "thinking", text: delta.thinking });
                }
                if (delta.answer) {
                  cell.answerText += delta.answer;
                  send(res, { type: "delta", caseId: testCase.id, contextLength, modelId, channel: "answer", text: delta.answer });
                }
              },
            };
            try {
              last = retryContext
                ? await runVisualRetry({ ...chatOptions, mode: testCase.renderMode ?? "svg", runner: runChat })
                : visual && testCase.autoSplit
                ? await runVisualGeneration({
                    ...chatOptions,
                    runner: runChat,
                    mode: testCase.renderMode ?? "svg",
                    onStages: (stages, activeStage, metrics) => {
                      cell.stages = stages;
                      cell.activeStage = activeStage;
                      cell.thinkingText = stages[activeStage].thinkingText;
                      cell.answerText = stages[activeStage].answerText;
                      cell.metrics = metrics;
                      send(res, { type: "stages", caseId: testCase.id, modelId, stages, activeStage, metrics });
                    },
                  })
                : await runChat(chatOptions);
            } catch (err) {
              if (!visual || isAbortError(err) || modelSignal.aborted) throw err;
              cell.status = "error";
              cell.errorMessage = err instanceof Error ? err.message : String(err);
              publishVisualAttempt();
              continue;
            }
            if (visual) {
              Object.assign(cell, {
                status: last.aborted ? "aborted" : "completed",
                thinkingText: last.thinkingText,
                answerText: last.answerText,
                rawContent: last.rawContent,
                metrics: last.metrics,
              });
              publishVisualAttempt();
              if (last.aborted) {
                stoppedModels.add(modelId);
                return;
              }
              continue;
            }
            repeats.push(last.metrics);
            if (last.aborted) {
              stoppedModels.add(modelId);
              const stoppedResult: CaseModelRunResult = {
                ...cell,
                status: "aborted",
                errorMessage: undefined,
                thinkingText: last.thinkingText,
                answerText: last.answerText,
                rawContent: last.rawContent,
                metrics: averageMetrics(repeats),
                repeatRuns: repeats.length > 1 ? repeats : undefined,
              };
              results.set(cellKeyOf(stepKey, modelId), stoppedResult);
              send(res, { type: "result", result: stoppedResult });
              if (abort.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
              return;
            }
          }
          if (visual) return;
          if (!last) throw new Error("没有产生运行结果");
          if (chat && !last.answerText.trim()) throw new Error("模型未返回正文，请调整输出上限或切换模型");
          const finished: CaseModelRunResult = {
            ...cell,
            status: "completed",
            thinkingText: last.thinkingText,
            answerText: last.answerText,
            rawContent: last.rawContent,
            metrics: averageMetrics(repeats),
            repeatRuns: cellRepeatCount > 1 ? repeats : undefined,
          };
          results.set(cellKeyOf(stepKey, modelId), finished);
          send(res, { type: "result", result: finished });
        } catch (err) {
          if (isAbortError(err) || modelSignal.aborted) {
            cell.status = "aborted";
            cell.errorMessage = "已停止";
            publishVisualAttempt();
            results.set(cellKeyOf(stepKey, modelId), { ...cell });
            send(res, {
              type: "status",
              caseId: testCase.id,
              contextLength,
              modelId,
              modelName: model.name,
              status: "aborted",
              errorMessage: "已停止",
            });
            throw err;
          }
          cell.status = "error";
          cell.errorMessage = err instanceof Error ? err.message : String(err);
          publishVisualAttempt();
          results.set(cellKeyOf(stepKey, modelId), { ...cell });
          send(res, {
            type: "status",
            caseId: testCase.id,
            contextLength,
            modelId,
            modelName: model.name,
            status: "error",
            errorMessage: cell.errorMessage,
          });
        }
      },
    });
  } catch (err) {
    if (!isAbortError(err) && !abort.signal.aborted) {
      fatal = err instanceof Error ? err.message : String(err);
      send(res, { type: "fatal", message: fatal });
    }
  } finally {
    if (!chat) activeRuns.delete(runId);
  }

  const list = [...results.values()];
  // Preserve a retry even if warmup failed before the generation loop began.
  for (const result of list) {
    if (result.visualRetry && !result.visualAttempts?.length) {
      result.visualAttempts = [snapshotVisualAttempt(result, `${runId}:retry`, result.visualRetry.steps.at(-1)?.createdAt, new Date().toISOString())];
      send(res, { type: "result", result });
    }
  }
  const runModelMetas = models.map((model) => ({ id: model.id, name: model.name, isLocal: model.isLocal, engine: engines.get(model.id) }));
  const existingRecord = mergeRunId ? await getRun(mergeRunId).catch(() => null) : null;
  let record: RunRecord;
  if (existingRecord) {
    record = mergeRunRecord(existingRecord, {
      models: runModelMetas,
      targets: targets.length ? targets : undefined,
      results: list,
      replaceModelId,
      overrideParams: patchOverrideParams,
      aborted: abort.signal.aborted,
      fatal: Boolean(fatal),
    });
  } else {
    let recordModels = runModelMetas;
    let recordResults = list;
    let recordRequest = request;
    if (boardTargets && boardTargets.length > models.length) {
      try {
        const resolvedBoard = resolveTargetModels(boardTargets, allModels);
        const boardResults: CaseModelRunResult[] = [];
        for (const step of steps) {
          for (const model of resolvedBoard.models) {
            boardResults.push(
              results.get(cellKeyOf(step.stepKey, model.id)) ??
                emptyResult(step.testCase, model.id, model.name, step.contextLength),
            );
          }
        }
        recordModels = resolvedBoard.models.map((model) => ({
          id: model.id,
          name: model.name,
          isLocal: model.isLocal,
          engine: resolvedBoard.engines.get(model.id),
        }));
        recordResults = boardResults;
        recordRequest = {
          ...request,
          modelIds: resolvedBoard.models.map((model) => model.id),
          targets: boardTargets,
        };
      } catch {
        /* 评测台目标解析失败时回退到当前已运行模型 */
      }
    }
    const aborted = abort.signal.aborted || recordResults.some((item) => item.status === "aborted");
    const status: RunRecord["status"] = aborted ? "aborted" : fatal || recordResults.some((item) => item.status === "error") ? "error" : "completed";
    record = {
      id: runId,
      createdAt: new Date().toISOString(),
      status,
      request: recordRequest,
      cases: cases.map((testCase) => ({
        id: testCase.id,
        title: testCase.title,
        kind: testCase.kind,
        renderMode: testCase.renderMode,
        autoSplit: testCase.kind === "visual" && testCase.autoSplit ? true : undefined,
        contextLengths: resolvedCaseLengths.get(testCase.id),
        contextWindow: testCase.kind !== "context-speed" ? testCase.contextWindow : undefined,
        maxTokens: testCase.kind !== "context-speed" ? testCase.maxTokens : undefined,
        attachmentNames: hasAttachments ? attachments!.map((item) => item.name) : undefined,
      })),
      models: recordModels,
      results: recordResults,
    };
  }
  try {
    if (chat) {
      if (record.status === "completed" && record.results[0].status === "completed") {
        record = await chats.saveTurn(record, chat, getRun, saveRun, signalForModel(models[0].id));
      }
    } else {
      await saveRun(record);
    }
  } catch (err) {
    if (chat && isAbortError(err)) {
      record.status = "aborted";
    } else {
      if (chat) {
        record.status = "error";
        send(res, { type: "fatal", message: "会话保存失败，本轮未加入上下文" });
      }
      console.error("保存跑测记录失败", err);
    }
  } finally {
    if (chat) activeRuns.delete(runId);
  }
  clearInterval(keepalive);
  send(res, { type: "done", runId: record.id, status: record.status });
  if (!res.writableEnded) res.end();
}

export function createRunsRouter(overrides: Partial<RunDependencies> = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };
  const { getRun, deleteRun, deleteRuns, clearRuns } = dependencies;
  const runsRouter = Router();

  const chats = new ChatSessions();
  runsRouter.post("/stream", async (req, res, next) => {
    const { sessionId, comparisonId } = req.body?.chat ?? {};
    if (comparisonId != null && (sessionId != null || typeof comparisonId !== "string" || !/^chat-[a-f0-9]{32}$/.test(comparisonId))) {
      return next(new HttpError(400, "对比标识不合法"));
    }
    const id = sessionId ?? comparisonId;
    if (id != null && (typeof id !== "string" || !id)) return next(new HttpError(400, "会话标识不合法"));
    try {
      const stream = (abort: AbortController) => handleStream(req, res, dependencies, chats, abort);
      if (req.body?.chat) await chats.run(id, req.body.targets?.[0]?.cardId, stream);
      else await stream(new AbortController());
    } catch (err) {
      next(err);
    }
  });

  runsRouter.post("/:id/stop-model", (req, res) => {
    const modelId = typeof req.body?.modelId === "string" ? req.body.modelId : "";
    const controllers = activeRuns.get(req.params.id);
    const controller = modelId ? controllers?.get(modelId) : undefined;
    if (controller) controller.abort();
    res.json({ ok: !!controller });
  });

  runsRouter.get("/", async (_req, res, next) => {
    try {
      res.json(await listRuns());
    } catch (err) {
      next(err);
    }
  });

  runsRouter.post("/batch-delete", async (req, res, next) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      await chats.remove(ids, () => deleteRuns(ids));
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  runsRouter.delete("/", async (_req, res, next) => {
    try {
      await chats.remove(undefined, clearRuns);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  runsRouter.get("/:id", async (req, res, next) => {
    try {
      await chats.waitForWrite(req.params.id);
      const run = await getRun(req.params.id);
      if (!run) throw new HttpError(404, "记录不存在");
      res.json(run);
    } catch (err) {
      next(err);
    }
  });

  runsRouter.delete("/:id", async (req, res, next) => {
    try {
      const id = req.params.id;
      await chats.remove([id], async () => {
        if (!await getRun(id)) throw new HttpError(404, "记录不存在");
        await deleteRun(id);
      });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return runsRouter;
}

export const runsRouter = createRunsRouter();
