import type { RunCellView } from "@shared/runEvents";
import type { VisualRenderMode } from "@shared/types";
import { groupVisualAttempts, visualHistory } from "@shared/visualHistory";
import { ChevronDown, ChevronUp } from "lucide-react";
import { createHistoryScrollGesture } from "@shared/historyScroll";
import { useCallback, useEffect, useRef, useState } from "react";
import { extractVisualCode } from "../lib/format";
import { VisualStage } from "./VisualStage";

export function VisualComparisonHistory({ cell, mode }: { cell: RunCellView; mode: VisualRenderMode }) {
  const history = groupVisualAttempts(visualHistory(cell)).map((group) => group.latest);
  const live = cell.status === "running" || cell.status === "warming_up" || cell.status === "pending";
  const results = history.length ? [...history, ...(live ? [cell] : [])] : [cell];
  const [activeIndex, setActiveIndex] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const indexRef = useRef(0);
  const gestureRef = useRef(createHistoryScrollGesture());
  const currentIndex = Math.min(activeIndex, results.length - 1);
  const current = results[currentIndex];

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    // Keep the chosen result in view when the dialog or sidebar changes size.
    const observer = new ResizeObserver(() => {
      element.scrollTop = indexRef.current * element.clientHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const goTo = useCallback((index: number) => {
    const element = scrollRef.current;
    if (!element) return;
    const next = Math.max(0, Math.min(index, results.length - 1));
    element.scrollTo({ top: next * element.clientHeight, behavior: "instant" });
    indexRef.current = next;
    setActiveIndex(next);
  }, [results.length]);

  const onHistoryScroll = useCallback((delta: number) => {
    const direction = gestureRef.current(delta, performance.now());
    if (direction) goTo(indexRef.current + direction);
  }, [goTo]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || results.length < 2) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      onHistoryScroll(event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [onHistoryScroll, results.length]);

  return (
    <section aria-label={cell.modelName} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-panel">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-fg-strong" title={current.modelName}>{current.modelName}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" aria-label="上一次对比结果" title="上一次结果" disabled={currentIndex === 0} onClick={() => goTo(currentIndex - 1)}
            className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong disabled:opacity-30">
            <ChevronUp size={13} />
          </button>
          <button type="button" aria-label="下一次对比结果" title="下一次结果" disabled={currentIndex === results.length - 1} onClick={() => goTo(currentIndex + 1)}
            className="rounded-md p-1 text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong disabled:opacity-30">
            <ChevronDown size={13} />
          </button>
        </div>
      </div>
      <div
        ref={scrollRef}
        role="region"
        aria-label={`${cell.modelName} 的对比运行记录`}
        tabIndex={0}
        className="min-h-0 flex-1 snap-y snap-mandatory overflow-y-auto [overflow-anchor:none] [contain:size] overscroll-y-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40"
        onScroll={(event) => {
          const element = event.currentTarget;
          if (!element.clientHeight) return;
          const index = Math.max(0, Math.min(Math.round(element.scrollTop / element.clientHeight), results.length - 1));
          indexRef.current = index;
          setActiveIndex(index);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (["ArrowUp", "PageUp", "ArrowDown", "PageDown", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            goTo(event.key === "Home" ? 0 : event.key === "End" ? results.length - 1 : currentIndex + (["ArrowUp", "PageUp"].includes(event.key) ? -1 : 1));
          }
        }}
      >
        {results.map((result, index) => {
          const code = result.stages?.length
            ? [...result.stages].reverse().find((stage) => stage.code)?.code ?? null
            : extractVisualCode(result.answerText, mode);
          const generating = result.status === "running" || result.status === "warming_up";
          return (
            <div key={"id" in result ? result.id : "live"} role="group" aria-label={`第 ${index + 1} 次运行`}
              className="flex h-full min-h-0 snap-start snap-always flex-col overflow-hidden">
              <div className="min-h-0 flex-1 overflow-auto">
                {Math.abs(index - currentIndex) <= 1 && (code ? (
                  <VisualStage
                    mode={mode}
                    code={code}
                    fullHeight
                    paused={index !== currentIndex}
                    maxPixelRatio={mode === "3d" ? 1 : undefined}
                    onHistoryScroll={results.length > 1 ? onHistoryScroll : undefined}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center p-4 text-sm text-fg-muted">
                    {generating ? "生成中…" : result.status === "error" ? result.errorMessage || "生成失败" : result.status === "pending" ? "等待运行" : result.status === "aborted" ? "已停止" : "暂无可预览的输出"}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
