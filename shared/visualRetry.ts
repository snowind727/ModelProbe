import type { VisualRetryDestination, VisualRetryReason, VisualRuntimeDiagnostic } from "./types";

export const VISUAL_RETRY_REASONS: Record<VisualRetryReason, string> = {
  "runtime-error": "代码运行失败",
  "poor-result": "效果不好",
  "other-error": "其它异常",
};

export const VISUAL_DIAGNOSTIC_LABELS: Record<VisualRuntimeDiagnostic, string> = {
  "script-load": "脚本加载失败",
  reference: "访问了未定义的变量或对象",
  type: "调用或属性访问时发生类型错误",
  syntax: "JavaScript 语法错误",
  runtime: "页面执行时发生异常",
};

export function classifyVisualRuntimeError(message: string): VisualRuntimeDiagnostic {
  if (message.startsWith("脚本加载失败:")) return "script-load";
  if (/\bReferenceError\b|\bis not defined\b/.test(message)) return "reference";
  if (/\bTypeError\b|\bis not a function\b|\bCannot read propert/.test(message)) return "type";
  if (/\bSyntaxError\b|\bUnexpected token\b/.test(message)) return "syntax";
  return "runtime";
}

export function isSameVisualRetryProvider(
  source: VisualRetryDestination | undefined,
  destination: VisualRetryDestination,
): boolean {
  return source?.providerId === destination.providerId && source.endpointFingerprint === destination.endpointFingerprint;
}
