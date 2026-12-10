import type { VisualRenderMode, VisualRunAttempt } from "@shared/types";
import { ImageOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { extractVisualCode } from "../lib/format";
import { VisualStage } from "./VisualStage";

export function VisualThumbnail({ attempt, mode }: { attempt: VisualRunAttempt; mode: VisualRenderMode }) {
  const container = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(false);
  const code = useMemo(() => attempt.stages?.length
    ? [...attempt.stages].reverse().find((stage) => stage.code)?.code ?? null
    : extractVisualCode(attempt.answerText, mode), [attempt, mode]);
  const svgSource = useMemo(() => mode === "svg" && code
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(code.replace(/<svg\b([^>]*)>/i, (tag, attributes: string) =>
      /\bxmlns\s*=/.test(attributes) ? tag : `<svg xmlns="http://www.w3.org/2000/svg"${attributes}>`))}`
    : undefined, [mode, code]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const resize = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    const visibility = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: "80px" });
    resize.observe(element);
    visibility.observe(element);
    return () => { resize.disconnect(); visibility.disconnect(); };
  }, []);

  return (
    <span ref={container} aria-hidden="true" inert
      className="pointer-events-none relative mb-2.5 block aspect-[16/10] w-full overflow-hidden rounded-md border border-line/70 bg-surface dark:bg-ink">
      {code ? mode === "svg" ? (
        <img src={svgSource} alt="" loading="lazy" className="h-full w-full bg-white object-contain" />
      ) : visible && width > 0 ? (
        <span className="absolute left-0 top-0 block origin-top-left" style={{ width: 1024, height: 640, transform: `scale(${width / 1024})` }}>
          <VisualStage mode={mode} code={code} fullHeight thumbnail />
        </span>
      ) : null : (
        <span className="flex h-full items-center justify-center gap-1.5 text-[11px] text-fg-faint"><ImageOff size={14} />暂无画面</span>
      )}
    </span>
  );
}
