export const MAX_HTML_FILE_BYTES = 20 * 1024 * 1024;

const CANVAS_HINTS = /<canvas\b|three(?:\.min|\.module)?\.js|from\s+["']three\b|\bTHREE\.|\bwebgl2?\b|\.getContext\s*\(\s*["'](?:2d|webgl|webgl2|experimental-webgl|bitmaprenderer)["']|createElement\s*\(\s*["']canvas["']\s*\)|\bBABYLON\.|\bPIXI\.|\bnew\s+p5\b/i;

export type CaptureKind = "canvas" | "html";

export interface HtmlCaptureSuggestion {
  renderMode: "3d" | "html";
  captureKind: CaptureKind;
}

/** 根据 HTML 内容特征推荐默认预览与录制方式：含 Three.js / WebGL / Canvas 时默认走画布录制，纯 DOM/CSS 页面默认走整页录制。 */
export function detectHtmlCaptureMode(html: string): HtmlCaptureSuggestion {
  if (CANVAS_HINTS.test(html)) {
    return { renderMode: "3d", captureKind: "canvas" };
  }
  return { renderMode: "html", captureKind: "html" };
}

export function isSupportedHtmlFile(file: { name: string; type?: string }): boolean {
  const name = file.name.trim().toLowerCase();
  if (name.endsWith(".html") || name.endsWith(".htm")) return true;
  const type = (file.type || "").trim().toLowerCase();
  return type === "text/html" || type === "application/xhtml+xml";
}

export function deriveRecordingLabel(fileName: string, html: string): string {
  const cleaned = fileName.trim().replace(/\.(?:html?|xhtml)$/i, "").trim();
  if (cleaned) return cleaned;
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch?.[1]?.replace(/\s+/g, " ").trim();
  if (title) return title.slice(0, 80);
  return "HTML录制";
}
