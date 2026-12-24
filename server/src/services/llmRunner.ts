import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { normalizeProviderBaseUrl } from "../../../shared/modelCatalog";
import type { ApiProtocol, DiscoveredModel, InferenceEngine, ModelConfig, RunAttachment, SpeedMetrics, TestCase } from "../../../shared/types";
import {
  detectEngineFromEndpoint,
  detectEngineFromHeaders,
  detectEngineFromLocalPort,
  detectEngineFromModelItem,
  type ModelEngineHint,
} from "./engineDetect";
import { startProcessMemorySampler, type ProcessMemorySample } from "./processMemory";
import { buildChatRequest, protocolPingRequest, readProtocolEvent } from "./protocols";
import { resolveOutputBudget } from "./tokenBudget";

export interface ChatRunOutput {
  thinkingText: string;
  answerText: string;
  rawContent: string;
  metrics: SpeedMetrics;
  aborted?: boolean;
}

export interface RunChatOptions {
  model: ModelConfig;
  messages: TestCase["messages"];
  attachments?: RunAttachment[];
  temperature?: number;
  contextWindow?: number;
  maxTokens?: number;
  timeoutSec?: number;
  reasoningEffort?: string;
  reasoningOff?: boolean;
  thinkingBudget?: number;
  signal?: AbortSignal;
  returnPartialOnAbort?: boolean;
  onFirstToken?: (ttftMs: number) => void;
  onDelta?: (delta: { thinking?: string; answer?: string }) => void;
  onMetrics?: (metrics: SpeedMetrics, stageMetrics?: SpeedMetrics) => void;
}

interface UsageInfo {
  prompt_tokens?: number;
  completion_tokens?: number;
  reasoning_tokens?: number;
}

const OPEN_TAG = "<think>";
const CLOSE_TAG = "</think>";

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return text.match(/[\u3400-\u9fff]|[A-Za-z0-9]+|[^\s]/g)?.length ?? 0;
}

/** 贴近现代 BPE（Qwen / Llama / GPT 等）的文本 token 估算，用于流式批推或无 usage 兜底。 */
export function estimateBpeTokens(text: string): number {
  if (!text) return 0;
  const parts = text.match(/[\u3400-\u9fff]+|[0-9]+|[A-Za-z]+|\n+|[^\s\u3400-\u9fffA-Za-z0-9]+/g);
  if (!parts) return 0;
  let total = 0;
  for (const part of parts) {
    const code = part.charCodeAt(0);
    if (code >= 0x3400 && code <= 0x9fff) {
      total += Math.max(1, Math.round(part.length * 0.78));
    } else if (code >= 48 && code <= 57) {
      total += Math.max(1, Math.round(part.length * 0.85));
    } else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      total += part.length <= 8 ? 1 : Math.ceil(part.length / 5);
    } else {
      total += Math.ceil(part.length / 2);
    }
  }
  return total;
}

/**
 * 结合 SSE chunk 计数与 BPE 估算：
 * - 单 token 逐块推送的引擎（llama.cpp / MLX / Splash / vLLM / Ollama）优先采用 chunk 数；
 * - 若单块包含多个 token（云端批推 / 推测解码）或异常逐字符拆分，自动回退到 BPE 估算。
 */
export function resolveStreamTokens(text: string, chunks: number, bpeEstimate = estimateBpeTokens(text)): number {
  if (!text) return 0;
  if (chunks <= 0) return bpeEstimate;
  if (bpeEstimate > Math.max(chunks * 1.35, chunks + 3)) return bpeEstimate;
  if (chunks >= 16 && bpeEstimate > 0 && chunks > bpeEstimate * 2.2) return bpeEstimate;
  return chunks;
}

function finite1(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(1));
}

function holdSuffix(text: string, tag: string): number {
  const max = Math.min(text.length, tag.length - 1);
  for (let len = max; len > 0; len -= 1) {
    if (tag.startsWith(text.slice(text.length - len))) return len;
  }
  return 0;
}

/** 跨 chunk 识别 <think> 标签。标签可能被切成 "</thi" + "nk>"。 */
export class ThinkSplitter {
  private mode: "outside" | "thinking" = "outside";
  private carry = "";
  thinking = "";
  answer = "";

  push(chunk: string): { thinking: string; answer: string; closed: boolean } {
    let buf = this.carry + chunk;
    this.carry = "";
    let thinking = "";
    let answer = "";
    let closed = false;
    while (buf.length) {
      if (this.mode === "thinking") {
        const idx = buf.indexOf(CLOSE_TAG);
        if (idx === -1) {
          const keep = holdSuffix(buf, CLOSE_TAG);
          const emit = buf.slice(0, buf.length - keep);
          thinking += emit;
          this.thinking += emit;
          this.carry = buf.slice(buf.length - keep);
          break;
        }
        const emit = buf.slice(0, idx);
        thinking += emit;
        this.thinking += emit;
        buf = buf.slice(idx + CLOSE_TAG.length);
        this.mode = "outside";
        closed = true;
      } else {
        const idx = buf.indexOf(OPEN_TAG);
        if (idx === -1) {
          const keep = holdSuffix(buf, OPEN_TAG);
          const emit = buf.slice(0, buf.length - keep);
          answer += emit;
          this.answer += emit;
          this.carry = buf.slice(buf.length - keep);
          break;
        }
        const emit = buf.slice(0, idx);
        answer += emit;
        this.answer += emit;
        buf = buf.slice(idx + OPEN_TAG.length);
        this.mode = "thinking";
      }
    }
    return { thinking, answer, closed };
  }

  finish(): { thinking: string; answer: string } {
    if (!this.carry) return { thinking: "", answer: "" };
    const leftover = this.carry;
    this.carry = "";
    if (this.mode === "thinking") {
      this.thinking += leftover;
      return { thinking: leftover, answer: "" };
    }
    this.answer += leftover;
    return { thinking: "", answer: leftover };
  }
}

export function computeDecodeTokensPerSec(
  completionTokens: number,
  decodeMs: number,
  totalMs: number,
  hasFirstToken: boolean,
): number {
  if (completionTokens > 1 && hasFirstToken) {
    return finite1((completionTokens - 1) / Math.max(decodeMs / 1000, 0.001));
  }
  if (completionTokens === 1) {
    return finite1(1 / Math.max(totalMs / 1000, 0.001));
  }
  if (completionTokens > 1) {
    return finite1(completionTokens / Math.max(totalMs / 1000, 0.001));
  }
  return 0;
}

export function buildMetrics(input: {
  tStart: number;
  tFirst: number | null;
  tThinkStart: number | null;
  tThinkEnd: number | null;
  tEnd: number;
  estimatedPromptTokens: number;
  thinkingText: string;
  answerText: string;
  estimatedThinkingTokens?: number;
  estimatedAnswerTokens?: number;
  usage: UsageInfo | null;
  processMemoryMb: number | null;
  processMemoryDeltaMb: number | null;
  processMemoryBaselineMb?: number | null;
  processMemorySource?: SpeedMetrics["processMemorySource"];
  live?: boolean;
}): SpeedMetrics {
  const estThinking = input.estimatedThinkingTokens ?? estimateTokens(input.thinkingText);
  const estAnswer = input.estimatedAnswerTokens ?? estimateTokens(input.answerText);
  let tokenCountSource: SpeedMetrics["tokenCountSource"] = "estimated";
  let completionTokens = 0;
  let thinkingTokens = 0;
  let answerTokens = 0;
  const promptTokens: number | null =
    typeof input.usage?.prompt_tokens === "number" && Number.isFinite(input.usage.prompt_tokens)
      ? Math.round(input.usage.prompt_tokens)
      : null;

  if (typeof input.usage?.completion_tokens === "number" && Number.isFinite(input.usage.completion_tokens)) {
    tokenCountSource = "usage";
    completionTokens = Math.max(0, Math.round(input.usage.completion_tokens));
    if (typeof input.usage.reasoning_tokens === "number" && Number.isFinite(input.usage.reasoning_tokens)) {
      thinkingTokens = Math.min(completionTokens, Math.max(0, Math.round(input.usage.reasoning_tokens)));
      answerTokens = Math.max(0, completionTokens - thinkingTokens);
    } else {
      const est = estThinking + estAnswer;
      if (est > 0) {
        thinkingTokens = Math.round((completionTokens * estThinking) / est);
        answerTokens = Math.max(0, completionTokens - thinkingTokens);
      } else {
        answerTokens = completionTokens;
      }
    }
  } else {
    thinkingTokens = estThinking;
    answerTokens = estAnswer;
    completionTokens = thinkingTokens + answerTokens;
    if (completionTokens === 0 && (input.thinkingText || input.answerText)) {
      completionTokens = 1;
      if (input.answerText) answerTokens = 1;
      else thinkingTokens = 1;
    }
  }

  const totalMs = Math.max(0, Math.round(input.tEnd - input.tStart));
  const ttftMs = input.tFirst == null ? null : Math.max(0, Math.round(input.tFirst - input.tStart));
  const decodeMs =
    input.tFirst == null
      ? input.live && completionTokens === 0
        ? 0
        : totalMs
      : Math.max(Math.round(input.tEnd - input.tFirst), 1);
  const thinkingMs =
    input.tThinkStart == null ? null : Math.max(0, Math.round((input.tThinkEnd ?? input.tEnd) - input.tThinkStart));
  const effectivePromptTokens = input.live ? promptTokens ?? 0 : promptTokens ?? input.estimatedPromptTokens;
  const prefillTokensPerSec =
    !input.live && ttftMs != null && ttftMs > 0 && effectivePromptTokens > 0
      ? finite1(effectivePromptTokens / Math.max(ttftMs / 1000, 0.001))
      : null;
  const decodeTokensPerSec = computeDecodeTokensPerSec(completionTokens, decodeMs, totalMs, input.tFirst != null);
  const e2eTokensPerSec = finite1(completionTokens / Math.max(totalMs / 1000, 0.001));

  return {
    ttftMs,
    thinkingMs,
    decodeMs,
    totalMs,
    promptTokens: promptTokens ?? (input.estimatedPromptTokens > 0 ? input.estimatedPromptTokens : null),
    thinkingTokens,
    answerTokens,
    completionTokens,
    tokenCountSource,
    prefillTokensPerSec,
    decodeTokensPerSec,
    e2eTokensPerSec,
    processMemoryMb: input.processMemoryMb,
    processMemoryDeltaMb: input.processMemoryDeltaMb,
    processMemoryBaselineMb: input.processMemoryBaselineMb,
    processMemorySource: input.processMemorySource,
  };
}

export function averageMetrics(list: SpeedMetrics[]): SpeedMetrics {
  if (list.length === 0) {
    return buildMetrics({
      tStart: 0,
      tFirst: null,
      tThinkStart: null,
      tThinkEnd: null,
      tEnd: 0,
      estimatedPromptTokens: 0,
      thinkingText: "",
      answerText: "",
      usage: { completion_tokens: 0 },
      processMemoryMb: null,
      processMemoryDeltaMb: null,
    });
  }
  if (list.length === 1) return list[0];
  const mean = (pick: (item: SpeedMetrics) => number) => {
    const values = list.map(pick).filter((value) => Number.isFinite(value));
    if (!values.length) return 0;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  };
  const meanNull = (pick: (item: SpeedMetrics) => number | null) => {
    const values = list.map(pick).filter((value): value is number => value != null && Number.isFinite(value));
    if (!values.length) return null;
    return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  };
  const meanFloatNull = (pick: (item: SpeedMetrics) => number | null) => {
    const values = list.map(pick).filter((value): value is number => value != null && Number.isFinite(value));
    if (!values.length) return null;
    return finite1(values.reduce((sum, value) => sum + value, 0) / values.length);
  };
  // Keep the peak, baseline and source from the attempt with the greatest delta.
  const memorySample = list.reduce((best, item) =>
    (item.processMemoryDeltaMb ?? -1) > (best.processMemoryDeltaMb ?? -1) ? item : best,
  );
  return {
    ttftMs: meanNull((item) => item.ttftMs),
    thinkingMs: meanNull((item) => item.thinkingMs),
    decodeMs: Math.round(mean((item) => item.decodeMs)),
    totalMs: Math.round(mean((item) => item.totalMs)),
    promptTokens: meanNull((item) => item.promptTokens),
    thinkingTokens: Math.round(mean((item) => item.thinkingTokens)),
    answerTokens: Math.round(mean((item) => item.answerTokens)),
    completionTokens: Math.round(mean((item) => item.completionTokens)),
    tokenCountSource: list.some((item) => item.tokenCountSource === "estimated") ? "estimated" : "usage",
    prefillTokensPerSec: meanFloatNull((item) => item.prefillTokensPerSec),
    decodeTokensPerSec: finite1(mean((item) => item.decodeTokensPerSec)),
    e2eTokensPerSec: finite1(mean((item) => item.e2eTokensPerSec)),
    processMemoryMb: memorySample.processMemoryMb,
    processMemoryDeltaMb: memorySample.processMemoryDeltaMb,
    processMemoryBaselineMb: memorySample.processMemoryBaselineMb,
    processMemorySource: memorySample.processMemorySource,
  };
}

interface Accum {
  splitter: ThinkSplitter;
  thinkingText: string;
  answerText: string;
  rawContent: string;
  thinkingChunks: number;
  answerChunks: number;
  tStart: number;
  tFirst: number | null;
  tThinkStart: number | null;
  tThinkEnd: number | null;
  usage: UsageInfo | null;
}

function createAccum(tStart: number): Accum {
  return {
    splitter: new ThinkSplitter(),
    thinkingText: "",
    answerText: "",
    rawContent: "",
    thinkingChunks: 0,
    answerChunks: 0,
    tStart,
    tFirst: null,
    tThinkStart: null,
    tThinkEnd: null,
    usage: null,
  };
}

function noteFirst(acc: Accum, now: number) {
  if (acc.tFirst == null) acc.tFirst = now;
}

function noteThinking(acc: Accum, now: number, text: string) {
  if (!text) return;
  noteFirst(acc, now);
  if (acc.tThinkStart == null) acc.tThinkStart = now;
  acc.thinkingText += text;
}

function absorbDelta(acc: Accum, delta: Record<string, unknown> | undefined, now: number): { thinking: string; answer: string } {
  let thinking = "";
  let answer = "";
  if (!delta) return { thinking, answer };
  const reasoning = delta.reasoning_content ?? delta.reasoning;
  if (typeof reasoning === "string" && reasoning) {
    noteThinking(acc, now, reasoning);
    acc.thinkingChunks += 1;
    acc.rawContent += reasoning;
    thinking += reasoning;
  }
  if (typeof delta.content === "string" && delta.content) {
    const piece = acc.splitter.push(delta.content);
    if (piece.thinking) {
      noteThinking(acc, now, piece.thinking);
      acc.thinkingChunks += 1;
      thinking += piece.thinking;
    }
    if (piece.answer) {
      noteFirst(acc, now);
      if (acc.tThinkStart != null && acc.tThinkEnd == null) acc.tThinkEnd = now;
      acc.answerText += piece.answer;
      acc.answerChunks += 1;
      answer += piece.answer;
    } else if (piece.closed && acc.tThinkStart != null && acc.tThinkEnd == null) {
      acc.tThinkEnd = now;
    }
    acc.rawContent += delta.content;
  }
  return { thinking, answer };
}

function captureUsage(acc: Accum, payload: Record<string, unknown>) {
  const usage = payload.usage;
  if (usage && typeof usage === "object") {
    const raw = usage as {
      prompt_tokens?: number;
      completion_tokens?: number;
      input_tokens?: number;
      output_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
    const promptTokens = raw.prompt_tokens ?? raw.input_tokens;
    const completionTokens = raw.completion_tokens ?? raw.output_tokens;
    if (typeof promptTokens === "number" || typeof completionTokens === "number") {
      acc.usage = {
        prompt_tokens: promptTokens ?? acc.usage?.prompt_tokens,
        completion_tokens: completionTokens ?? acc.usage?.completion_tokens,
        reasoning_tokens: raw.completion_tokens_details?.reasoning_tokens ?? acc.usage?.reasoning_tokens,
      };
    }
  }
  const usageMeta = payload.usageMetadata;
  if (usageMeta && typeof usageMeta === "object") {
    const raw = usageMeta as {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      thoughtsTokenCount?: number;
    };
    acc.usage = {
      prompt_tokens: raw.promptTokenCount ?? acc.usage?.prompt_tokens,
      completion_tokens:
        typeof raw.candidatesTokenCount === "number"
          ? raw.candidatesTokenCount + (raw.thoughtsTokenCount ?? 0)
          : acc.usage?.completion_tokens,
      reasoning_tokens: raw.thoughtsTokenCount ?? acc.usage?.reasoning_tokens,
    };
  }
}

async function readSse(
  stream: ReadableStream<Uint8Array>,
  acc: Accum,
  onDelta: RunChatOptions["onDelta"],
  signal?: AbortSignal,
  protocol: ApiProtocol = "openai-completions",
) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const handlePayload = (payload: Record<string, unknown>) => {
    captureUsage(acc, payload);
    if (protocol !== "openai-completions") {
      const piece = readProtocolEvent(protocol, payload);
      const now = performance.now();
      if (piece.thinking) {
        noteThinking(acc, now, piece.thinking);
        acc.thinkingChunks += 1;
        onDelta?.({ thinking: piece.thinking });
      }
      if (piece.answer) {
        noteFirst(acc, now);
        if (acc.tThinkStart != null && acc.tThinkEnd == null) acc.tThinkEnd = now;
        acc.answerText += piece.answer;
        acc.answerChunks += 1;
        acc.rawContent += piece.answer;
        onDelta?.({ answer: piece.answer });
      }
      return;
    }
    const choices = Array.isArray(payload.choices) ? payload.choices : [];
    for (const choice of choices) {
      if (!choice || typeof choice !== "object") continue;
      const delta = (choice as { delta?: Record<string, unknown> }).delta;
      const now = performance.now();
      const piece = absorbDelta(acc, delta, now);
      if (piece.thinking) onDelta?.({ thinking: piece.thinking });
      if (piece.answer) onDelta?.({ answer: piece.answer });
    }
  };
  const consumeBlock = (raw: string) => {
    const data = raw
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) return false;
    if (data === "[DONE]") return true;
    try {
      handlePayload(JSON.parse(data) as Record<string, unknown>);
    } catch {
      /* 忽略心跳或半截注释 */
    }
    return false;
  };
  try {
    while (true) {
      if (signal?.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let splitAt = buffer.indexOf("\n\n");
      while (splitAt >= 0) {
        const raw = buffer.slice(0, splitAt);
        buffer = buffer.slice(splitAt + 2);
        if (consumeBlock(raw)) return;
        splitAt = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) consumeBlock(buffer);
  } finally {
    reader.releaseLock();
  }
}

function abortError(): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  return !!err && typeof err === "object" && "name" in err && (err as { name?: string }).name === "AbortError";
}

function joinSignals(signals: AbortSignal[]): AbortSignal {
  const live = signals.filter(Boolean);
  if (live.length === 1) return live[0];
  return AbortSignal.any(live);
}

interface StreamHttpResponse {
  ok: boolean;
  status: number;
  contentType: string;
  body: ReadableStream<Uint8Array>;
  text: () => Promise<string>;
}

/**
 * 使用原生 node:http / node:https 发起长连接流式 POST，显式 setTimeout(0)，
 * 避免 Node.js 内置 fetch (undici) 默认 5 分钟 headersTimeout/bodyTimeout 截断长上下文或数小时推理任务。
 */
function postChat(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<StreamHttpResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const target = new URL(url);
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const transport = target.protocol === "https:" ? https : http;
    const req = transport.request(
      target,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": String(payload.length),
        },
      },
      (res) => {
        res.setTimeout(0);
        const status = res.statusCode ?? 0;
        const rawCt = res.headers["content-type"];
        const contentType = Array.isArray(rawCt) ? rawCt.join("; ") : rawCt ?? "";
        const webStream = Readable.toWeb(res) as ReadableStream<Uint8Array>;
        const onAbortAfterHeaders = () => {
          res.destroy(abortError());
          req.destroy(abortError());
        };
        signal?.addEventListener("abort", onAbortAfterHeaders, { once: true });
        res.once("close", () => signal?.removeEventListener("abort", onAbortAfterHeaders));
        resolve({
          ok: status >= 200 && status < 300,
          status,
          contentType,
          body: webStream,
          text: async () => {
            const reader = webStream.getReader();
            const decoder = new TextDecoder();
            let out = "";
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                out += decoder.decode(value, { stream: true });
              }
              out += decoder.decode();
            } finally {
              reader.releaseLock();
            }
            return out;
          },
        });
      },
    );
    req.setTimeout(0);
    const onAbort = () => {
      req.destroy(abortError());
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    req.once("response", () => signal?.removeEventListener("abort", onAbort));
    req.once("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.aborted ? abortError() : err);
    });
    req.end(payload);
  });
}

function buildSignal(baseSignal: AbortSignal | undefined, timeoutSec: number | undefined): AbortSignal | undefined {
  const signals: AbortSignal[] = [];
  if (baseSignal) signals.push(baseSignal);
  if (typeof timeoutSec === "number" && Number.isFinite(timeoutSec) && timeoutSec > 0) {
    signals.push(AbortSignal.timeout(timeoutSec * 1000));
  }
  return signals.length ? joinSignals(signals) : undefined;
}

export async function warmupModel(model: ModelConfig, signal?: AbortSignal): Promise<void> {
  const protocol = model.protocol ?? "openai-completions";
  const effectiveSignal = buildSignal(signal, model.defaultParams?.timeoutSec);
  const request = buildChatRequest({
    protocol,
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    modelId: model.modelId ?? "",
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 1,
    stream: protocol === "gemini",
  });
  const headers = { ...request.headers };
  if (protocol !== "gemini") headers.Accept = "application/json";
  const res = await postChat(request.url, headers, request.body, effectiveSignal);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`预热失败 HTTP ${res.status}${text ? `: ${text.slice(0, 240)}` : ""}`);
  }
  await res.text().catch(() => "");
}

export async function runChat(opts: RunChatOptions): Promise<ChatRunOutput> {
  const timeoutSec = opts.timeoutSec ?? opts.model.defaultParams?.timeoutSec ?? 0;
  const signal = buildSignal(opts.signal, timeoutSec);
  const protocol = opts.model.protocol ?? "openai-completions";
  const estimatedPromptTokens = opts.messages.reduce((sum, msg) => sum + estimateTokens(msg.content), 0);
  const maxTokens = resolveOutputBudget({
    contextWindow: opts.contextWindow,
    maxTokens: opts.maxTokens,
    estimatedPromptTokens,
  });
  const request = buildChatRequest({
    protocol,
    baseUrl: opts.model.baseUrl,
    apiKey: opts.model.apiKey,
    modelId: opts.model.modelId ?? "",
    messages: opts.messages,
    attachments: opts.attachments,
    temperature: opts.temperature,
    maxTokens,
    stream: true,
    includeUsage: protocol === "openai-completions",
    reasoningEffort: opts.reasoningEffort,
    reasoningOff: opts.reasoningOff,
    thinkingBudget: opts.thinkingBudget,
  });

  const sampler = await startProcessMemorySampler(opts.model.baseUrl, opts.model.isLocal);
  const tStart = performance.now();
  const acc = createAccum(tStart);
  let cachedThinkingLen = 0;
  let cachedThinkingBpe = 0;
  let cachedAnswerLen = 0;
  let cachedAnswerBpe = 0;
  const estimateCached = () => {
    if (acc.thinkingText.length !== cachedThinkingLen) {
      cachedThinkingLen = acc.thinkingText.length;
      cachedThinkingBpe = estimateBpeTokens(acc.thinkingText);
    }
    if (acc.answerText.length !== cachedAnswerLen) {
      cachedAnswerLen = acc.answerText.length;
      cachedAnswerBpe = estimateBpeTokens(acc.answerText);
    }
    return {
      estimatedThinkingTokens: resolveStreamTokens(acc.thinkingText, acc.thinkingChunks, cachedThinkingBpe),
      estimatedAnswerTokens: resolveStreamTokens(acc.answerText, acc.answerChunks, cachedAnswerBpe),
    };
  };
  let metricsTimer: ReturnType<typeof setInterval> | null = null;
  let metricsClosed = false;
  const emitLiveMetrics = () => {
    if (metricsClosed || !opts.onMetrics) return;
    const mem = sampler.snapshot();
    const { estimatedThinkingTokens, estimatedAnswerTokens } = estimateCached();
    opts.onMetrics(
      buildMetrics({
        tStart: acc.tStart,
        tFirst: acc.tFirst,
        tThinkStart: acc.tThinkStart,
        tThinkEnd: acc.tThinkEnd,
        tEnd: performance.now(),
        estimatedPromptTokens: 0,
        thinkingText: acc.thinkingText,
        answerText: acc.answerText,
        estimatedThinkingTokens,
        estimatedAnswerTokens,
        usage: acc.usage,
        processMemoryMb: mem.processMemoryMb,
        processMemoryDeltaMb: mem.processMemoryDeltaMb,
        processMemoryBaselineMb: mem.processMemoryBaselineMb,
        processMemorySource: mem.processMemorySource,
        live: true,
      }),
    );
  };
  const stopLiveMetrics = () => {
    metricsClosed = true;
    if (metricsTimer) {
      clearInterval(metricsTimer);
      metricsTimer = null;
    }
  };
  if (opts.onMetrics) {
    metricsTimer = setInterval(emitLiveMetrics, 200);
    metricsTimer.unref?.();
  }
  let firstTokenNotified = false;
  const notifyFirstToken = () => {
    if (!firstTokenNotified && acc.tFirst != null) {
      firstTokenNotified = true;
      opts.onFirstToken?.(Math.max(0, Math.round(acc.tFirst - acc.tStart)));
      emitLiveMetrics();
    }
  };
  const emitDelta: RunChatOptions["onDelta"] = (delta) => {
    notifyFirstToken();
    opts.onDelta?.(delta);
  };
  const finalize = async (aborted?: boolean): Promise<ChatRunOutput> => {
    stopLiveMetrics();
    const leftover = acc.splitter.finish();
    if (leftover.thinking) {
      noteThinking(acc, performance.now(), leftover.thinking);
      opts.onDelta?.({ thinking: leftover.thinking });
    }
    if (leftover.answer) {
      noteFirst(acc, performance.now());
      acc.answerText += leftover.answer;
      opts.onDelta?.({ answer: leftover.answer });
    }
    const tEnd = performance.now();
    const mem: ProcessMemorySample = await sampler.stop().catch(() => ({ processMemoryMb: null, processMemoryDeltaMb: null }));
    // buildMetrics estimates from the complete text when the upstream token total is missing.
    const splitEstimates = Number.isFinite(acc.usage?.completion_tokens) ? estimateCached() : undefined;
    const metrics = buildMetrics({
      tStart: acc.tStart,
      tFirst: acc.tFirst,
      tThinkStart: acc.tThinkStart,
      tThinkEnd: acc.tThinkEnd,
      tEnd,
      estimatedPromptTokens,
      thinkingText: acc.thinkingText,
      answerText: acc.answerText,
      ...splitEstimates,
      usage: acc.usage,
      processMemoryMb: mem.processMemoryMb,
      processMemoryDeltaMb: mem.processMemoryDeltaMb,
      processMemoryBaselineMb: mem.processMemoryBaselineMb,
      processMemorySource: mem.processMemorySource,
    });
    return {
      thinkingText: acc.thinkingText,
      answerText: acc.answerText,
      rawContent: acc.rawContent,
      metrics,
      aborted,
    };
  };
  try {
    let response = await postChat(request.url, request.headers, request.body, signal);
    if (response.status === 400 && protocol === "openai-completions") {
      await response.text().catch(() => "");
      const retry = buildChatRequest({
        protocol,
        baseUrl: opts.model.baseUrl,
        apiKey: opts.model.apiKey,
        modelId: opts.model.modelId ?? "",
        messages: opts.messages,
        attachments: opts.attachments,
        temperature: opts.temperature,
        maxTokens,
        stream: true,
        includeUsage: false,
        reasoningEffort: opts.reasoningEffort,
        reasoningOff: opts.reasoningOff,
        thinkingBudget: opts.thinkingBudget,
      });
      response = await postChat(retry.url, retry.headers, retry.body, signal);
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}${text ? `: ${text.slice(0, 400)}` : ""}`);
    }

    const contentType = response.contentType;
    if (contentType.includes("text/event-stream") && response.body) {
      await readSse(response.body, acc, emitDelta, signal, protocol);
    } else {
      const text = await response.text();
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Error(text.slice(0, 400) || "上游返回了无法解析的响应");
      }
      captureUsage(acc, payload);
      const message = (payload.choices as Array<{ message?: Record<string, unknown> }> | undefined)?.[0]?.message;
      const now = performance.now();
      if (message) {
        const piece = absorbDelta(acc, {
          content: message.content,
          reasoning_content: message.reasoning_content ?? message.reasoning,
        }, now);
        if (piece.thinking) opts.onDelta?.({ thinking: piece.thinking });
        if (piece.answer) opts.onDelta?.({ answer: piece.answer });
      }
    }

    return await finalize(false);
  } catch (err) {
    stopLiveMetrics();
    if ((isAbortError(err) || signal?.aborted) && opts.returnPartialOnAbort) {
      return await finalize(true);
    }
    await sampler.stop().catch(() => undefined);
    throw err;
  }
}

export async function pingModel(model: ModelConfig): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const protocol = model.protocol ?? "openai-completions";
  const { url, headers } = protocolPingRequest(protocol, model.baseUrl, model.apiKey);
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      headers,
      redirect: model.apiKey ? "manual" : "follow",
      signal: AbortSignal.timeout(8000),
    });
    const latencyMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, latencyMs, error: `HTTP ${res.status}${text ? `: ${text.slice(0, 180)}` : ""}` };
    }
    await res.text().catch(() => "");
    return { ok: true, latencyMs };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    return { ok: false, latencyMs, error: err instanceof Error ? err.message : String(err) };
  }
}

interface ListedModel extends ModelEngineHint {
  is_helper?: boolean;
  reasoning_efforts?: string[] | null;
}

/** 取 `.omlx/models/<组织>/...` 里的组织文件夹。GGUF 优先用 source_path。 */
export function modelFolderPrefix(filePath?: string | null): string | null {
  if (!filePath) return null;
  const normalized = filePath.replace(/\\/g, "/");
  const marker = "/models/";
  const at = normalized.toLowerCase().lastIndexOf(marker);
  if (at < 0) return null;
  const folder = normalized.slice(at + marker.length).split("/").filter(Boolean)[0];
  return folder || null;
}

export function presentModel(model: ListedModel, fallbackEngine?: InferenceEngine): DiscoveredModel | null {
  if (!model.id || model.is_helper) return null;
  const folder = modelFolderPrefix(model.source_path) ?? modelFolderPrefix(model.model_path);
  const efforts = (model.reasoning_efforts ?? []).filter((item) => typeof item === "string" && item.length > 0);
  const engine = detectEngineFromModelItem(model, { isOmlx: true }) ?? fallbackEngine;
  return {
    id: model.id,
    name: folder ? `${folder}/${model.id}` : model.id,
    input: ["text"],
    reasoningEnabled: efforts.length > 0,
    reasoningEfforts: efforts.map((level) => ({ level, apiValue: level })),
    ...(engine ? { engine } : {}),
  };
}

function presentIds(ids: string[], engine?: InferenceEngine): DiscoveredModel[] {
  return ids.map((id) => ({ id, name: id, ...(engine ? { engine } : {}) }));
}

function byFolder(models: DiscoveredModel[]): DiscoveredModel[] {
  const folderOf = (name: string) => {
    const slash = name.indexOf("/");
    return slash < 0 ? "" : name.slice(0, slash);
  };
  return [...models].sort((a, b) => {
    const folderOrder = folderOf(a.name).localeCompare(folderOf(b.name), "en", { sensitivity: "base" });
    if (folderOrder !== 0) return folderOrder;
    return a.name.localeCompare(b.name, "en", { sensitivity: "base" });
  });
}

export async function discoverModels(baseUrl: string, apiKey?: string, preset?: string): Promise<DiscoveredModel[]> {
  const base = normalizeProviderBaseUrl(baseUrl);
  if (!base) throw new Error("请先填写 Base URL");
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const fetchCatalog = (url: string) => fetch(url, {
    headers,
    redirect: apiKey ? "manual" : "follow",
    signal: AbortSignal.timeout(8000),
  });
  const errors: string[] = [];
  const strata = preset === "strata" || /:47831(?:\/|$)/.test(base);
  const endpointEngine = detectEngineFromEndpoint(base, preset);
  let processEnginePromise: Promise<InferenceEngine | undefined> | undefined;
  const getProcessEngine = () => (processEnginePromise ??= detectEngineFromLocalPort(base));

  const resolveFallbackEngine = async (
    headerEngine?: InferenceEngine,
    serverEngine?: InferenceEngine,
  ): Promise<InferenceEngine | undefined> => {
    if (headerEngine) return headerEngine;
    if (serverEngine) return serverEngine;
    const processEngine = await getProcessEngine();
    if (processEngine) return processEngine;
    return endpointEngine;
  };

  const runnableFromStatus = async (knownServerEngine?: InferenceEngine): Promise<DiscoveredModel[] | null> => {
    try {
      const statusRes = await fetchCatalog(`${base}/models/status`);
      if (!statusRes.ok) return null;
      const status = (await statusRes.json()) as { models?: ListedModel[] };
      if (!Array.isArray(status.models)) return null;
      const headerEngine = detectEngineFromHeaders(statusRes.headers);
      const needsFallback = status.models.some((item) => item.id && !item.is_helper && !detectEngineFromModelItem(item, { isOmlx: true }));
      const fallbackEngine = needsFallback ? await resolveFallbackEngine(headerEngine, knownServerEngine) : undefined;
      return byFolder(status.models.flatMap((item) => {
        const presented = presentModel(item, fallbackEngine);
        return presented ? [presented] : [];
      }));
    } catch {
      return null;
    }
  };

  if (preset === "omlx") {
    const ids = await runnableFromStatus("mlx");
    if (ids) return ids;
  }

  try {
    const res = await fetchCatalog(`${base}/models`);
    if (res.ok) {
      const headerEngine = detectEngineFromHeaders(res.headers);
      const data = (await res.json()) as { data?: ListedModel[] };
      const rows = data.data ?? [];
      const omlx = preset === "omlx" || rows.some((item) => item.owned_by === "omlx");
      if (omlx && preset !== "omlx") {
        const ids = await runnableFromStatus(headerEngine ?? "mlx");
        if (ids) return ids;
      }
      const presented = rows.flatMap((item) => {
        if (!item.id) return [];
        const engine = detectEngineFromModelItem(item);
        return [{ id: item.id, name: item.id, ...(engine ? { engine } : {}) }];
      });
      if (presented.length) {
        if (presented.some((item) => !item.engine)) {
          const fallbackEngine = await resolveFallbackEngine(headerEngine);
          if (fallbackEngine) {
            return presented.map((item) => (item.engine ? item : { ...item, engine: fallbackEngine }));
          }
        }
        return presented;
      }
      if (strata) {
        throw new Error("Strata 当前没有已加载的模型。它一次只能加载一个，请先在 Strata 里加载，再回来拉取。");
      }
      if (omlx) return presented;
      errors.push("OpenAI /models 返回空列表");
    } else {
      errors.push(`GET /models HTTP ${res.status}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Strata")) throw err;
    errors.push(err instanceof Error ? err.message : String(err));
  }

  if (strata || preset === "omlx") {
    throw new Error(errors[0] || "无法拉取模型列表");
  }

  const origin = base.replace(/\/v1$/, "");
  try {
    const res = await fetchCatalog(`${origin}/api/tags`);
    if (res.ok) {
      const headerEngine = detectEngineFromHeaders(res.headers);
      const data = (await res.json()) as { models?: Array<{ name?: string }> };
      const names = (data.models ?? []).map((item) => item.name).filter((id): id is string => !!id);
      if (names.length) {
        const fallbackEngine = await resolveFallbackEngine(headerEngine);
        return presentIds(names, fallbackEngine);
      }
      errors.push("Ollama /api/tags 返回空列表");
    } else {
      errors.push(`GET /api/tags HTTP ${res.status}`);
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  throw new Error(errors[0] || "无法拉取模型列表");
}
