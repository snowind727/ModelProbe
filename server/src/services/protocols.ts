import { createHash } from "node:crypto";
import type { ApiProtocol, ModelConfig, RunAttachment, TestCase } from "../../../shared/types";

export interface ChatRequestParts {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface ProtocolPiece {
  thinking: string;
  answer: string;
}

function trimBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

export function providerEndpointFingerprint(model: Pick<ModelConfig, "baseUrl" | "protocol" | "isLocal" | "createdAt">): string {
  const identity = [trimBase(model.baseUrl), model.protocol ?? "openai-completions", model.isLocal, model.createdAt];
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

export function protocolEndpoint(protocol: ApiProtocol, baseUrl: string, modelId: string): string {
  const base = trimBase(baseUrl);
  if (protocol === "openai-completions") {
    return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  }
  if (protocol === "openai-responses") {
    return base.endsWith("/responses") ? base : `${base}/responses`;
  }
  if (protocol === "anthropic-messages") {
    if (base.endsWith("/messages")) return base;
    if (base.endsWith("/v1")) return `${base}/messages`;
    return `${base}/v1/messages`;
  }
  const root = base.replace(/\/models\/[^/]+:streamGenerateContent$/, "");
  return `${root}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
}

export function protocolHeaders(protocol: ApiProtocol, apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (protocol === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
    return headers;
  }
  if (!apiKey) return headers;
  if (protocol === "gemini") {
    headers["x-goog-api-key"] = apiKey;
    return headers;
  }
  headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

export function protocolPingRequest(
  protocol: ApiProtocol,
  baseUrl: string,
  apiKey?: string,
): { url: string; headers: Record<string, string> } {
  const base = trimBase(baseUrl);
  const headers: Record<string, string> = {};
  if (protocol === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    if (apiKey) headers["x-api-key"] = apiKey;
    const root = base.replace(/\/messages$/, "");
    const url = root.endsWith("/models")
      ? root
      : root.endsWith("/v1")
        ? `${root}/models`
        : `${root}/v1/models`;
    return { url, headers };
  }
  if (protocol === "gemini") {
    if (apiKey) headers["x-goog-api-key"] = apiKey;
    const root = base.replace(/\/models\/[^/]+:streamGenerateContent$/, "").replace(/\/models$/, "");
    return { url: `${root}/models`, headers };
  }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const root = base.replace(/\/chat\/completions$/, "").replace(/\/responses$/, "").replace(/\/models$/, "");
  return { url: `${root}/models`, headers };
}

function splitSystem(messages: TestCase["messages"]): { system: string; rest: TestCase["messages"] } {
  const system = messages.filter((item) => item.role === "system").map((item) => item.content).join("\n\n");
  const rest = messages.filter((item) => item.role !== "system");
  return { system, rest };
}

function lastUserIndex(messages: TestCase["messages"]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === "user") return i;
  }
  return messages.length - 1;
}

function dataUrlOf(att: RunAttachment): string {
  return `data:${att.mimeType || "application/octet-stream"};base64,${att.base64}`;
}

function isDeepSeekBase(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "api.deepseek.com" || host.endsWith(".deepseek.com");
  } catch {
    return /deepseek\.com/i.test(baseUrl);
  }
}

function isOpenAIBase(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "api.openai.com" || host.endsWith(".openai.com");
  } catch {
    return /openai\.com/i.test(baseUrl);
  }
}

export function buildChatRequest(input: {
  protocol: ApiProtocol;
  baseUrl: string;
  apiKey?: string;
  modelId: string;
  messages: TestCase["messages"];
  attachments?: RunAttachment[];
  temperature?: number;
  maxTokens?: number;
  stream: boolean;
  includeUsage?: boolean;
  reasoningEffort?: string;
  reasoningOff?: boolean;
  thinkingBudget?: number;
}): ChatRequestParts {
  const protocol = input.protocol;
  const url = protocolEndpoint(protocol, input.baseUrl, input.modelId);
  const headers = protocolHeaders(protocol, input.apiKey);
  const maxTokens = input.maxTokens;
  if (maxTokens != null && (!Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
    throw new Error("输出 token 上限必须是正整数，或留空以跟随推理引擎");
  }
  if (input.thinkingBudget != null && (!Number.isSafeInteger(input.thinkingBudget) || input.thinkingBudget < 0)) {
    throw new Error("thinking_budget 必须是非负整数");
  }
  const attachments = input.attachments?.length ? input.attachments : undefined;
  const deepseek = isDeepSeekBase(input.baseUrl);

  if (protocol === "openai-completions") {
    const attachAt = attachments ? lastUserIndex(input.messages) : -1;
    const messages = input.messages.map((item, idx) => {
      if (!attachments || idx !== attachAt) return item;
      const parts: unknown[] = attachments.map((att) =>
        att.mimeType.startsWith("image/")
          ? { type: "image_url", image_url: { url: dataUrlOf(att) } }
          : { type: "file", file: { filename: att.name, file_data: dataUrlOf(att) } },
      );
      parts.push({ type: "text", text: item.content });
      return { role: item.role, content: parts };
    });
    const body: Record<string, unknown> = {
      model: input.modelId,
      messages,
      stream: input.stream,
    };
    if (typeof input.temperature === "number") body.temperature = input.temperature;
    if (maxTokens != null) body.max_tokens = maxTokens;
    if (input.includeUsage && input.stream) body.stream_options = { include_usage: true };
    if (input.reasoningOff) {
      if (deepseek) body.thinking = { type: "disabled" };
      else if (isOpenAIBase(input.baseUrl)) {
        body.reasoning_effort = input.reasoningEffort && input.reasoningEffort !== "off" ? input.reasoningEffort : "none";
      } else {
        body.reasoning_effort = input.reasoningEffort || "off";
      }
    } else if (input.reasoningEffort) {
      if (deepseek) body.thinking = { type: "enabled" };
      body.reasoning_effort = input.reasoningEffort;
    }
    if (input.thinkingBudget != null && !input.reasoningOff) {
      body.thinking_budget = input.thinkingBudget;
    }
    return { url, headers, body };
  }

  if (protocol === "openai-responses") {
    const attachAt = attachments ? lastUserIndex(input.messages) : -1;
    const items = input.messages.map((item, idx) => {
      if (!attachments || idx !== attachAt) return { role: item.role, content: item.content };
      const parts: unknown[] = attachments.map((att) =>
        att.mimeType.startsWith("image/")
          ? { type: "input_image", image_url: dataUrlOf(att) }
          : { type: "input_file", filename: att.name, file_data: dataUrlOf(att) },
      );
      parts.push({ type: "input_text", text: item.content });
      return { role: item.role, content: parts };
    });
    const body: Record<string, unknown> = {
      model: input.modelId,
      input: items,
      stream: input.stream,
    };
    if (maxTokens != null) body.max_output_tokens = maxTokens;
    if (typeof input.temperature === "number") body.temperature = input.temperature;
    if (input.reasoningOff) {
      body.reasoning = {
        effort: input.reasoningEffort && input.reasoningEffort !== "off" ? input.reasoningEffort : "none",
      };
    } else if (input.reasoningEffort) {
      body.reasoning = { effort: input.reasoningEffort };
    }
    return { url, headers, body };
  }

  if (protocol === "anthropic-messages") {
    if (maxTokens == null) {
      throw new Error("Anthropic Messages 协议要求显式指定 max_tokens，请在模型配置或用例中填写输出 token 上限");
    }
    const { system, rest } = splitSystem(input.messages);
    const attachAt = attachments ? lastUserIndex(rest) : -1;
    const body: Record<string, unknown> = {
      model: input.modelId,
      max_tokens: maxTokens,
      messages: rest.map((item, idx) => {
        const role = item.role === "assistant" ? "assistant" : "user";
        if (!attachments || idx !== attachAt) return { role, content: item.content };
        const blocks: unknown[] = attachments.map((att) =>
          att.mimeType.startsWith("image/")
            ? { type: "image", source: { type: "base64", media_type: att.mimeType, data: att.base64 } }
            : { type: "document", source: { type: "base64", media_type: att.mimeType || "application/pdf", data: att.base64 } },
        );
        blocks.push({ type: "text", text: item.content });
        return { role, content: blocks };
      }),
      stream: input.stream,
    };
    if (system) body.system = system;
    if (typeof input.temperature === "number") body.temperature = input.temperature;
    if (input.reasoningOff) {
      body.thinking = { type: "disabled" };
    } else if (input.reasoningEffort && /^\d+$/.test(input.reasoningEffort)) {
      body.thinking = { type: "enabled", budget_tokens: Number(input.reasoningEffort) };
    } else if (input.reasoningEffort) {
      body.thinking = { type: "adaptive" };
      body.output_config = { effort: input.reasoningEffort };
    }
    return { url, headers, body };
  }

  const { system, rest } = splitSystem(input.messages);
  const attachAt = attachments ? lastUserIndex(rest) : -1;
  const body: Record<string, unknown> = {
    contents: rest.map((item, idx) => {
      const role = item.role === "assistant" ? "model" : "user";
      const parts: unknown[] = [];
      if (attachments && idx === attachAt) {
        for (const att of attachments) {
          parts.push({ inlineData: { mimeType: att.mimeType || "application/octet-stream", data: att.base64 } });
        }
      }
      parts.push({ text: item.content });
      return { role, parts };
    }),
    generationConfig: {
      ...(maxTokens != null ? { maxOutputTokens: maxTokens } : {}),
      ...(typeof input.temperature === "number" ? { temperature: input.temperature } : {}),
      ...(!input.reasoningOff && input.reasoningEffort
        ? { thinkingConfig: { thinkingLevel: input.reasoningEffort } }
        : input.reasoningOff
          ? { thinkingConfig: { thinkingBudget: 0 } }
          : {}),
    },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  return { url, headers, body };
}

export function readProtocolEvent(protocol: ApiProtocol, payload: Record<string, unknown>): ProtocolPiece {
  if (protocol === "openai-responses") {
    const type = String(payload.type ?? "");
    const delta = typeof payload.delta === "string" ? payload.delta : "";
    if (type.includes("reasoning") && delta) return { thinking: delta, answer: "" };
    if (type.includes("output_text") && delta) return { thinking: "", answer: delta };
    return { thinking: "", answer: "" };
  }
  if (protocol === "anthropic-messages") {
    const delta = payload.delta;
    if (!delta || typeof delta !== "object") return { thinking: "", answer: "" };
    const piece = delta as { type?: string; text?: string; thinking?: string };
    if (piece.type === "thinking_delta") return { thinking: piece.thinking ?? "", answer: "" };
    if (piece.type === "text_delta") return { thinking: "", answer: piece.text ?? "" };
    return { thinking: "", answer: "" };
  }
  if (protocol === "gemini") {
    const candidates = Array.isArray(payload.candidates) ? payload.candidates : [];
    const parts = (candidates[0] as { content?: { parts?: Array<{ text?: string; thought?: boolean }> } } | undefined)?.content?.parts ?? [];
    let thinking = "";
    let answer = "";
    for (const part of parts) {
      if (!part.text) continue;
      if (part.thought) thinking += part.text;
      else answer += part.text;
    }
    return { thinking, answer };
  }
  return { thinking: "", answer: "" };
}
