import type { VisualRenderMode } from "./types";

/**
 * 从模型回答中提取可直出渲染的 SVG 或单文件 HTML 代码。
 * 兼容带 ```svg / ```xml / ```html 代码围栏、未闭合围栏与直接输出标签等情况。
 */
export function extractVisualCode(raw: string, mode: VisualRenderMode): string | null {
  const text = raw.replace(/\r\n/g, "\n").trim();
  if (!text) return null;

  if (mode === "svg") {
    const fenced = text.match(/```(?:svg|xml|html)?[^\n]*\n([\s\S]*?<svg[\s\S]*?<\/svg>[\s\S]*?)(?:\n?```|$)/i);
    const candidate = fenced ? fenced[1] : text;
    const svgMatch = candidate.match(/<svg\b[\s\S]*?<\/svg>/i);
    return svgMatch ? svgMatch[0].trim() : null;
  }

  const blocks = [...text.matchAll(/```([a-z0-9_-]*)[^\n]*\n([\s\S]*?)(?:\n?```|$)/gi)];
  const htmlBlocks = blocks
    .map((m) => ({ lang: (m[1] || "").toLowerCase(), body: m[2].trim() }))
    .filter((b) => /<(?:!doctype\s+html|html|body|div|style|script)\b/i.test(b.body));
  if (htmlBlocks.length) {
    const preferred =
      htmlBlocks.find((b) => (b.lang === "html" || b.lang === "htm") && /<!doctype\s+html|<html\b/i.test(b.body)) ??
      htmlBlocks.find((b) => /<!doctype\s+html|<html\b/i.test(b.body)) ??
      htmlBlocks.find((b) => b.lang === "html" || b.lang === "htm") ??
      htmlBlocks.reduce((best, item) => (item.body.length > best.body.length ? item : best));
    return preferred.body;
  }
  const docMatch = text.match(/(<!doctype\s+html[\s\S]*<\/html>|<html\b[\s\S]*<\/html>)/i);
  if (docMatch) return docMatch[1].trim();
  if (/<style\b[\s\S]*<\/style>/i.test(text) && /<(?:div|main|section|body)\b/i.test(text)) {
    return text;
  }
  return null;
}

/** 确保独立 SVG 携带 XML 命名空间，避免作为独立文件或 data URI 渲染时裂图。 */
export function normalizeSvg(code: string): string {
  return code.replace(/<svg\b([^>]*)>/i, (tag, attributes: string) =>
    /\bxmlns\s*=/.test(attributes) ? tag : `<svg xmlns="http://www.w3.org/2000/svg"${attributes}>`,
  );
}

export function toSvgDataUri(code: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalizeSvg(code))}`;
}

export function formatExportFileName(label: string, extension: string, now = new Date()): string {
  const base = label.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[.\s]+$/, "").slice(0, 100) || "预览画面";
  const ext = extension.replace(/^\.+/, "") || "txt";
  return `${base}-${now.toISOString().slice(0, 19).replace(/[T:]/g, "-")}.${ext}`;
}

/** 根据预览模式构造可独立打开的导出文件内容与文件名。 */
export function buildVisualExportFile(code: string, mode: VisualRenderMode, label: string, now = new Date()): {
  fileName: string;
  mimeType: string;
  content: string;
} {
  if (mode === "svg") {
    return {
      fileName: formatExportFileName(label, "svg", now),
      mimeType: "image/svg+xml;charset=utf-8",
      content: normalizeSvg(code),
    };
  }
  const content = /<(?:!doctype|html)\b/i.test(code)
    ? code
    : `<!doctype html><html><head><meta charset="utf-8"></head><body>${code}</body></html>`;
  return {
    fileName: formatExportFileName(label, "html", now),
    mimeType: "text/html;charset=utf-8",
    content,
  };
}
