// 前后端共享数据契约：聚焦「上下文测速」与「直观画面对比」。

export type ProviderPreset = "omlx" | "strata" | "custom";

export type ApiProtocol = "openai-completions" | "openai-responses" | "anthropic-messages" | "gemini";

export type InferenceEngine = "llama.cpp" | "mlx" | "strata" | "splash";

export interface ReasoningLevel {
  level: string;
  apiValue: string;
}

export interface DiscoveredModel {
  id: string;
  name: string;
  engine?: InferenceEngine;
  contextWindow?: number;
  maxTokens?: number;
  input?: Array<"text" | "image">;
  reasoningEnabled?: boolean;
  reasoningEfforts?: ReasoningLevel[];
}

export interface ModelConfig {
  id: string;
  name: string;
  preset: ProviderPreset;
  isLocal: boolean;
  baseUrl: string;
  protocol?: ApiProtocol;
  apiKey?: string;
  modelId?: string;
  tags?: string[];
  defaultParams?: {
    temperature?: number;
    maxTokens?: number;
    timeoutSec?: number;
  };
  models?: DiscoveredModel[];
  createdAt: string;
}

/** 返回给前端的模型配置：apiKey 已脱敏。 */
export interface ModelConfigView extends ModelConfig {
  hasApiKey: boolean;
  endpointFingerprint: string;
}

export type CaseKind = "context-speed" | "visual" | "text";

export type VisualRenderMode = "svg" | "html" | "3d";

export interface TestCase {
  id: string;
  title: string;
  kind: CaseKind;
  builtin?: boolean;
  /** 是否在评测台隐藏（默认 false，即上架）。 */
  hidden?: boolean;
  description: string;
  /** 仅 visual 用例使用：决定卡片直出渲染器。 */
  renderMode?: VisualRenderMode;
  /** 仅画面用例：先自动规划，再分三阶段生成完整代码。 */
  autoSplit?: boolean;
  /** 仅 context-speed 用例使用：默认上下文档位（token 数）。 */
  contextLengths?: number[];
  /** 画面/文本用例的上下文窗口预算；留空继承模型配置。 */
  contextWindow?: number;
  /** 画面/文本用例的最大输出 token 数（思考＋正文）；留空继承模型配置。 */
  maxTokens?: number;
  /** 提示词消息。context-speed 用例中可使用 {{CONTEXT}} 占位符插入动态上下文。 */
  messages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
  }>;
}

export interface SpeedMetrics {
  ttftMs: number | null;
  thinkingMs: number | null;
  decodeMs: number;
  totalMs: number;
  promptTokens: number | null;
  thinkingTokens: number;
  answerTokens: number;
  completionTokens: number;
  tokenCountSource: "usage" | "estimated";
  prefillTokensPerSec: number | null;
  decodeTokensPerSec: number;
  e2eTokensPerSec: number;
  /** 本地推理引擎进程树峰值物理内存（MB），云端模型为 null。 */
  processMemoryMb: number | null;
  /** 请求期间进程内存峰值减去请求前基线（MB）；开启预热时基线已包含模型加载。 */
  processMemoryDeltaMb: number | null;
  /** 与峰值采用相同口径的请求前基线（MB），旧记录可能缺失。 */
  processMemoryBaselineMb?: number | null;
  /** macOS 字节级物理占用，或不支持时的 RSS；旧记录可能缺失。 */
  processMemorySource?: "footprint" | "rss";
}

export interface CaseModelRunResult {
  caseId: string;
  /** 聊天会话按轮次保存，每条结果对应一个用户输入。 */
  chatPrompt?: string;
  /** 可读性对比只保留本轮附件名称，不保存文件内容。 */
  chatAttachmentNames?: string[];
  /** 记录本轮实际接收方和流请求，供续聊校验和断线恢复使用。 */
  chatEndpointFingerprint?: string;
  chatTurnId?: string;
  /** 仅 context-speed 有效，标记当前单元格对应的上下文档位（token 数）。 */
  contextLength?: number;
  modelId: string;
  modelName: string;
  status: "pending" | "warming_up" | "running" | "completed" | "error" | "aborted";
  errorMessage?: string;
  thinkingText: string;
  answerText: string;
  rawContent: string;
  metrics?: SpeedMetrics;
  repeatRuns?: SpeedMetrics[];
  stages?: VisualGenerationStage[];
  activeStage?: number;
  /** 画面用例的独立运行结果，按运行时间从旧到新保存，包含最新一次。 */
  visualAttempts?: VisualRunAttempt[];
  /** 生成该结果时的原始题面，重试时沿用，避免用例修改影响旧结果。 */
  originalMessages?: TestCase["messages"];
  visualDestination?: VisualRetryDestination;
  visualRetry?: VisualRetryRecord;
}

export type VisualRunAttempt = Pick<CaseModelRunResult,
  "modelName" | "status" | "errorMessage" | "thinkingText" | "answerText" | "rawContent" | "metrics" | "stages" | "activeStage" | "originalMessages" | "visualDestination" | "visualRetry"
> & {
  id: string;
  startedAt?: string;
  completedAt?: string;
};

export interface VisualGenerationStage {
  title: string;
  task: string;
  kind: "planning" | "generation";
  status: "pending" | "running" | "completed" | "error" | "aborted";
  thinkingText: string;
  answerText: string;
  code?: string;
  errorMessage?: string;
  metrics?: SpeedMetrics;
}

export interface RunTarget {
  /** Independent card identity, allowing multiple cards with the same model and effort. */
  cardId?: string;
  providerId: string;
  modelId: string;
  reasoningEffort?: string;
  label?: string;
}

export interface RunAttachment {
  name: string;
  mimeType: string;
  size: number;
  /** 纯 Base64 内容（不含 data:...;base64, 前缀），直接发给模型不做文字提取。 */
  base64: string;
}

export type RunRepeatCount = 1 | 2 | 3 | 4 | 5;

export type VisualRetryReason = "runtime-error" | "poor-result" | "other-error";

export type VisualRuntimeDiagnostic = "script-load" | "reference" | "type" | "syntax" | "runtime";

export interface VisualRetryDestination {
  providerId: string;
  modelId: string;
  endpointFingerprint: string;
}

export interface VisualRetryStep {
  reason: VisualRetryReason;
  details?: string;
  diagnostics?: VisualRuntimeDiagnostic[];
  /** 旧历史记录中的页面报错原文，仅用于本地回放。 */
  runtimeErrors?: string[];
  createdAt: string;
}

export interface VisualRetryRecord {
  sourceAttemptId: string;
  stageIndex?: number;
  steps: VisualRetryStep[];
}

export interface VisualRetryRequest {
  sourceAttemptId: string;
  reason: VisualRetryReason;
  details?: string;
  diagnostics?: VisualRuntimeDiagnostic[];
  stageIndex?: number;
  destination: VisualRetryDestination;
  allowDestinationChange?: boolean;
}

export interface StartRunRequest {
  caseIds: string[];
  chat?: {
    message: string;
    sessionId?: string;
    /** 首轮并发请求共用的对比标识。 */
    comparisonId?: string;
    cardOrder?: string[];
    turnCount: number;
    endpointFingerprint: string;
    allowDestinationChange?: boolean;
  };
  modelIds?: string[];
  targets?: RunTarget[];
  /** 可选覆盖 context-speed 用例的测试档位（token 数列表）。 */
  contextLengths?: number[];
  /** 可选上传文档，直接透传给模型，不提取文字。 */
  attachments?: RunAttachment[];
  executionMode: "parallel" | "sequential" | "manual";
  warmup: boolean;
  /** 测速用例取均值，画面用例分别保留每次结果。 */
  repeatCount: RunRepeatCount;
  overrideParams?: {
    temperature?: number;
    /** 仅对 oMLX (/v1/chat/completions) 生效：思考 token 占 maxTokens 的上限比例（0 < ratio < 1）。 */
    thinkingBudgetRatio?: number;
  };
  /** 单卡重跑或手动逐卡运行时，将本次结果合并到已有历史记录中。 */
  mergeRunId?: string;
  /** 单卡重跑且切换思考档位时，被替换的旧 modelId。 */
  replaceModelId?: string;
  /** 手动模式首次运行单个卡片时，提供当前评测台的完整目标列表，以便历史记录保留全部对比模型。 */
  boardTargets?: RunTarget[];
  /** 画面类用例基于指定历史结果继续修正，固定执行一次。 */
  visualRetry?: VisualRetryRequest;
}

export interface RunCaseMeta {
  id: string;
  title: string;
  kind: CaseKind;
  renderMode?: VisualRenderMode;
  autoSplit?: boolean;
  contextLengths?: number[];
  contextWindow?: number;
  maxTokens?: number;
  attachmentNames?: string[];
}

export interface RunModelMeta {
  id: string;
  name: string;
  isLocal: boolean;
  engine?: InferenceEngine;
}

export interface RunRecord {
  id: string;
  /** 会话开始时的预设消息，后续轮次沿用。 */
  chatSeed?: TestCase["messages"];
  chatCardOrder?: string[];
  createdAt: string;
  status: "completed" | "aborted" | "error";
  request: StartRunRequest;
  cases: RunCaseMeta[];
  models: RunModelMeta[];
  results: CaseModelRunResult[];
}

export interface RunSummary {
  id: string;
  createdAt: string;
  status: RunRecord["status"];
  executionMode: StartRunRequest["executionMode"];
  warmup: boolean;
  repeatCount: RunRepeatCount;
  caseTitles: string[];
  modelNames: string[];
  cases: RunCaseMeta[];
  models: RunModelMeta[];
  results: RunResultSummary[];
}

/** 历史列表使用的轻量结果，不包含模型正文、思考或阶段代码。 */
export interface RunResultSummary {
  caseId: string;
  contextLength?: number;
  modelId: string;
  modelName: string;
  status: CaseModelRunResult["status"];
  errorMessage?: string;
  metrics?: SpeedMetrics;
  hasAnswer: boolean;
  stageCount: number;
  completedStageCount: number;
  /** 画面结果所属原始运行轮次（从 1 开始），仅画面结果提供。 */
  attemptRound?: number;
  /** 画面重试版本在所属轮次内的重试序号（从 1 开始），原始版本省略。 */
  attemptRetry?: number;
  /** 画面结果在同模型时间线中的运行时间，旧记录可能缺失。 */
  startedAt?: string;
  completedAt?: string;
}

export type RunStreamEvent =
  | { type: "hello"; runId: string }
  | {
      type: "status";
      caseId: string;
      contextLength?: number;
      modelId: string;
      modelName: string;
      status: CaseModelRunResult["status"];
      errorMessage?: string;
      attempt?: number;
      repeatCount?: number;
    }
  | { type: "clear"; caseId: string; contextLength?: number; modelId: string }
  | {
      type: "stages";
      caseId: string;
      modelId: string;
      stages: VisualGenerationStage[];
      activeStage: number;
      metrics?: SpeedMetrics;
    }
  | {
      type: "delta";
      caseId: string;
      contextLength?: number;
      modelId: string;
      channel: "thinking" | "answer";
      text: string;
    }
  | {
      type: "ttft";
      caseId: string;
      contextLength?: number;
      modelId: string;
      ttftMs: number;
    }
  | {
      type: "metrics";
      caseId: string;
      contextLength?: number;
      modelId: string;
      metrics: SpeedMetrics;
      stageMetrics?: SpeedMetrics;
    }
  | { type: "result"; result: CaseModelRunResult }
  | { type: "done"; runId: string; status: RunRecord["status"] }
  | { type: "fatal"; message: string };
