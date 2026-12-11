import type { VisualRenderMode, VisualRunAttempt } from "@shared/types";
import { toSvgDataUri } from "@shared/visualCode";
import { ImageOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { extractVisualCode } from "../lib/format";
import { VisualStage } from "./VisualStage";

const THUMBNAIL_SNAPSHOT_LIMIT = 60;
const THUMBNAIL_SNAPSHOT_CACHE = new Map<string, string>();

function readCachedSnapshot(key: string | null): string | null {
  if (!key) return null;
  const hit = THUMBNAIL_SNAPSHOT_CACHE.get(key);
  if (!hit) return null;
  THUMBNAIL_SNAPSHOT_CACHE.delete(key);
  THUMBNAIL_SNAPSHOT_CACHE.set(key, hit);
  return hit;
}

function writeCachedSnapshot(key: string, dataUrl: string): void {
  if (THUMBNAIL_SNAPSHOT_CACHE.has(key)) THUMBNAIL_SNAPSHOT_CACHE.delete(key);
  THUMBNAIL_SNAPSHOT_CACHE.set(key, dataUrl);
  while (THUMBNAIL_SNAPSHOT_CACHE.size > THUMBNAIL_SNAPSHOT_LIMIT) {
    const oldest = THUMBNAIL_SNAPSHOT_CACHE.keys().next().value;
    if (oldest !== undefined) THUMBNAIL_SNAPSHOT_CACHE.delete(oldest);
    else break;
  }
}

export function VisualThumbnail({ attempt, mode }: { attempt: VisualRunAttempt; mode: VisualRenderMode }) {
  const container = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(false);
  const code = useMemo(() => attempt.stages?.length
    ? [...attempt.stages].reverse().find((stage) => stage.code)?.code ?? null
    : extractVisualCode(attempt.answerText, mode), [attempt, mode]);
  const svgSource = useMemo(() => (mode === "svg" && code ? toSvgDataUri(code) : undefined), [mode, code]);
  const snapshotKey = mode === "3d" && code ? `${mode}:${code}` : null;
  const [snapshot, setSnapshot] = useState<string | null>(() => readCachedSnapshot(snapshotKey));

  useEffect(() => {
    setSnapshot(readCachedSnapshot(snapshotKey));
  }, [snapshotKey]);

  const handleSnapshot = useCallback((dataUrl: string) => {
    if (!snapshotKey) return;
    writeCachedSnapshot(snapshotKey, dataUrl);
    setSnapshot(dataUrl);
  }, [snapshotKey]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const resize = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    const visibility = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: "80px" });
    resize.observe(element);
    visibility.observe(element);
    return () => { resize.disconnect(); visibility.disconnect(); };
  }, []);

  const virtualWidth = mode === "3d" ? 640 : 1024;
  const virtualHeight = mode === "3d" ? 400 : 640;

  return (
    <span ref={container} aria-hidden="true" inert
      className="pointer-events-none relative mb-2.5 block aspect-[16/10] w-full overflow-hidden rounded-md border border-line/70 bg-surface dark:bg-ink">
      {code ? mode === "svg" ? (
        <img src={svgSource} alt="" loading="lazy" className="h-full w-full bg-white object-contain" />
      ) : snapshot ? (
        <img src={snapshot} alt="" className="h-full w-full bg-[#0b0f17] object-cover" />
      ) : visible && width > 0 ? (
        <span className="absolute left-0 top-0 block origin-top-left" style={{ width: virtualWidth, height: virtualHeight, transform: `scale(${width / virtualWidth})` }}>
          <VisualStage mode={mode} code={code} fullHeight thumbnail maxPixelRatio={1} onSnapshot={mode === "3d" ? handleSnapshot : undefined} />
        </span>
      ) : null : (
        <span className="flex h-full items-center justify-center gap-1.5 text-[11px] text-fg-faint"><ImageOff size={14} />暂无画面</span>
      )}
    </span>
  );
}
