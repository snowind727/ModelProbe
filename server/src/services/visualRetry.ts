import type { TestCase, VisualRetryRecord, VisualRetryRequest, VisualRunAttempt } from "../../../shared/types";
import { VISUAL_DIAGNOSTIC_LABELS, VISUAL_RETRY_REASONS } from "../../../shared/visualRetry";
import { extractVisualCode } from "../../../shared/visualCode";
import { completeVisualCode } from "./visualGeneration";
import { runChat, type RunChatOptions } from "./llmRunner";

export function parseVisualRetry(input: unknown): VisualRetryRequest {
  const value = input as Partial<VisualRetryRequest> | null;
  if (!value || typeof value.sourceAttemptId !== "string" || !value.sourceAttemptId.trim() || value.sourceAttemptId.length > 2048
    || typeof value.reason !== "string" || !Object.hasOwn(VISUAL_RETRY_REASONS, value.reason)) {
    throw new Error("请选择有效的重试原因和原始运行结果");
  }
  if (value.details != null && (typeof value.details !== "string" || value.details.length > 4000)) {
    throw new Error("重试补充说明不能超过 4000 字");
  }
  if (value.stageIndex != null && (!Number.isSafeInteger(value.stageIndex) || value.stageIndex < 0)) {
    throw new Error("重试阶段不合法");
  }
  if (value.diagnostics != null && (!Array.isArray(value.diagnostics) || value.diagnostics.length > 5
    || value.diagnostics.some((item) => typeof item !== "string" || !Object.hasOwn(VISUAL_DIAGNOSTIC_LABELS, item)))) {
    throw new Error("页面报错类别不合法");
  }
  const destination = value.destination;
  if (!destination || typeof destination.providerId !== "string" || !destination.providerId
    || typeof destination.modelId !== "string" || !destination.modelId
    || typeof destination.endpointFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(destination.endpointFingerprint)) {
    throw new Error("请重新打开重试窗口并确认接收方");
  }
  return {
    sourceAttemptId: value.sourceAttemptId.trim(), reason: value.reason,
    details: value.details?.trim() || undefined,
    diagnostics: value.diagnostics ? [...new Set(value.diagnostics)] : undefined,
    stageIndex: value.stageIndex,
    destination: { providerId: destination.providerId, modelId: destination.modelId, endpointFingerprint: destination.endpointFingerprint },
    allowDestinationChange: value.allowDestinationChange === true,
  };
}

function summarizeFailure(message?: string): string {
  if (!message) return "";
  const status = /^(?:预热失败 )?HTTP ([45]\d\d)\b/.exec(message)?.[1];
  return status ? `上次请求失败（HTTP ${status}）。` : "上次运行发生异常。";
}

export function prepareVisualRetry(
  testCase: TestCase, source: VisualRunAttempt, history: VisualRunAttempt[],
  request: Omit<VisualRetryRequest, "destination" | "allowDestinationChange">,
) {
  if (testCase.kind !== "visual") throw new Error("只有画面用例支持基于结果重试");
  const selectedStage = request.stageIndex != null ? source.stages?.[request.stageIndex] : undefined;
  if (request.stageIndex != null && (!selectedStage || selectedStage.kind !== "generation")) throw new Error("所选重试阶段不存在");
  const mode = testCase.renderMode ?? "svg";
  const artifact = (attempt: VisualRunAttempt) => attempt.stages?.slice().reverse().find((stage) => stage.code)?.code
    || extractVisualCode(attempt.answerText, mode) || attempt.answerText;
  let current = source;
  let code = selectedStage ? selectedStage.code || selectedStage.answerText : artifact(current);
  const seen = new Set([current.id]);
  // A transport failure may have no output; keep repairing the last available artifact in this branch.
  while (!code && current.visualRetry) {
    const stageIndex = current.visualRetry.stageIndex;
    const parent = history.find((attempt) => attempt.id === current.visualRetry!.sourceAttemptId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    current = parent;
    code = stageIndex != null ? current.stages?.[stageIndex]?.code || current.stages?.[stageIndex]?.answerText || "" : artifact(current);
  }
  const originalMessages = (source.originalMessages ?? current.originalMessages ?? testCase.messages).map((message) => ({ ...message }));
  const metadata: VisualRetryRecord = {
    sourceAttemptId: source.id,
    stageIndex: request.stageIndex,
    steps: [
      ...(source.visualRetry?.steps ?? []).map(({ reason, details, diagnostics, createdAt }) => ({ reason, details, diagnostics: diagnostics?.slice(), createdAt })),
      { reason: request.reason, details: request.details, diagnostics: request.diagnostics?.slice(), createdAt: new Date().toISOString() },
    ],
  };
  const instructions = {
    "runtime-error": "优先定位并修复代码执行错误、依赖加载与初始化问题，保留已有可用功能和设计。",
    "poor-result": "在当前结果基础上改善视觉效果和交互，重新核对原始题面的布局、光影、细节等要求，保留已有可用功能。",
    "other-error": "结合异常说明检查服务调用中断、输出不完整或其它问题，在已有结果基础上恢复并完成原始需求。",
  }[request.reason];
  const messages: TestCase["messages"] = [
    ...originalMessages,
    ...(code ? [{ role: "assistant" as const, content: code }] : []),
    { role: "user", content: [
      `这是基于当前结果的第 ${metadata.steps.length} 次重试，原因：${VISUAL_RETRY_REASONS[request.reason]}。`,
      instructions,
      code ? "上面的 assistant 消息是当前需要继续修正的代码或输出。请增量修正，不要从头重新规划。" : "此前未返回可用代码，请根据原始需求完成可运行结果。",
      summarizeFailure(source.errorMessage || selectedStage?.errorMessage),
      request.diagnostics?.length ? `页面运行报错：${request.diagnostics.map((item) => VISUAL_DIAGNOSTIC_LABELS[item]).join("、")}。` : "",
      request.details ? `用户补充说明：${request.details}` : "",
      metadata.steps.length > 1 ? `此前重试原因：\n${metadata.steps.slice(0, -1).map((step, index) => `第 ${index + 1} 次：${VISUAL_RETRY_REASONS[step.reason]}`).join("\n")}` : "",
      `只返回完整可运行的${mode === "svg" ? " SVG" : "单文件 HTML"}代码，不返回差异补丁或省略片段。沿用原始依赖约束。`,
    ].filter(Boolean).join("\n\n") },
  ];
  return { metadata, originalMessages, messages };
}

export async function runVisualRetry(options: RunChatOptions & { mode: NonNullable<TestCase["renderMode"]>; runner?: typeof runChat }) {
  const { mode, runner = runChat, ...chatOptions } = options;
  const output = await runner(chatOptions);
  if (!output.aborted) completeVisualCode(output.answerText, mode);
  return output;
}
