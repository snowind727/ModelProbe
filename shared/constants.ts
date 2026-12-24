import type { ApiProtocol, CaseKind, InferenceEngine, VisualRenderMode } from "./types";

export const INFERENCE_ENGINES: Array<{ id: InferenceEngine; label: string }> = [
  { id: "llama.cpp", label: "llama.cpp" },
  { id: "mlx", label: "MLX" },
  { id: "strata", label: "Strata" },
  { id: "splash", label: "Splash" },
];

export const CHAT_CASE_ID = "text-chat";
export const MAX_RUN_ATTACHMENTS = 10;
export const ATTACHMENT_PROMPT = "请分析所附文件或图片。";

export const CASE_KIND_LABELS: Record<CaseKind, string> = {
  "context-speed": "上下文测速",
  visual: "画面展示",
  text: "文本生成",
};

export const CASE_KIND_ORDER: CaseKind[] = ["context-speed", "visual", "text"];

export const RENDER_MODE_LABELS: Record<VisualRenderMode, string> = {
  svg: "SVG 矢量画布",
  html: "HTML 交互页面",
  "3d": "3D 交互画面",
};

export const CONTEXT_TIERS: Array<{ tokens: number; label: string }> = [
  { tokens: 1024, label: "1K" },
  { tokens: 2048, label: "2K" },
  { tokens: 4096, label: "4K" },
  { tokens: 8192, label: "8K" },
  { tokens: 16384, label: "16K" },
  { tokens: 32768, label: "32K" },
  { tokens: 65536, label: "64K" },
  { tokens: 131072, label: "128K" },
  { tokens: 262144, label: "256K" },
];

export const DEFAULT_CONTEXT_LENGTH = 2048;

export const DEFAULT_OMLX_THINKING_MAX_TOKENS = 65536;

export const DEFAULT_CONTEXT_LENGTHS: number[] = CONTEXT_TIERS.map((tier) => tier.tokens);

export const API_PROTOCOLS: Array<{ id: ApiProtocol; label: string }> = [
  { id: "openai-completions", label: "OpenAI Chat Completions" },
  { id: "openai-responses", label: "OpenAI Responses" },
  { id: "anthropic-messages", label: "Anthropic Messages" },
  { id: "gemini", label: "Gemini API" },
];

export const REASONING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
