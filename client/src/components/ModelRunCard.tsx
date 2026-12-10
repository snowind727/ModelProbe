import type { RunCellView } from "@shared/runEvents";
import type { InferenceEngine, VisualRenderMode } from "@shared/types";
import { Brain, Check, ChevronDown, Code2, Columns2, Copy, Eye, Maximize2, MessageSquareText, PanelLeftOpen, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { extractVisualCode, fmtMs } from "../lib/format";
import { VisualStage } from "./VisualStage";
import { createHistoryScrollGesture } from "@shared/historyScroll";
import { visualHistory } from "@shared/visualHistory";
import { VisualHistorySidebar } from "./VisualHistorySidebar";
import { VisualComparisonHistory } from "./VisualComparisonHistory";
import { ModelCardHeader, type CardRerunConfig, type CardRerunSelection } from "./ModelCardHeader";
import { MetricsGrid } from "./MetricsGrid";
import { RecordingControls } from "./RecordingControls";
import { useCanvasRecording } from "../lib/useCanvasRecording";

interface Props {
  cell: RunCellView;
  comparisonCells?: RunCellView[];
  isLocal?: boolean;
  engine?: InferenceEngine;
  compact?: boolean;
  renderMode?: VisualRenderMode;
  highlightTtft?: boolean;
  highlightDecode?: boolean;
  highlightPrefill?: boolean;
  rerunConfig?: CardRerunConfig;
  onRun?: (selection?: CardRerunSelection) => void;
  onStop?: () => void;
  runDisabled?: boolean;
  onAdd?: (selection: CardRerunSelection) => void;
  onRemove?: () => void;
  addDisabled?: boolean;
  dragHandle?: ReactNode;
}

function PreviewModelName({ name }: { name: string }) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const text = textRef.current;
    if (!container || !text) return;
    let disposed = false;
    const fit = () => {
      if (disposed || !container.clientWidth) return;
      text.style.fontSize = "12px";
      const naturalWidth = text.getBoundingClientRect().width;
      const size = naturalWidth > container.clientWidth
        ? Math.max(9, Math.floor(12 * container.clientWidth / naturalWidth * 100) / 100)
        : 12;
      text.style.fontSize = `${size}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    void document.fonts.ready.then(fit);
    return () => { disposed = true; observer.disconnect(); };
  }, [name]);

  return <span ref={containerRef} title={name} className="min-w-0 flex-1 truncate font-bold text-fg-muted">
    <span ref={textRef} className="inline-block whitespace-nowrap">{name}</span>
  </span>;
}

export function ModelRunCard({
  cell,
  comparisonCells = [],
  isLocal,
  engine,
  compact,
  renderMode,
  highlightTtft,
  highlightDecode,
  highlightPrefill,
  rerunConfig,
  onRun,
  onStop,
  runDisabled,
  onAdd,
  onRemove,
  addDisabled,
  dragHandle,
}: Props) {
  const [selectedStageIndex, setSelectedStageIndex] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [thinkOpen, setThinkOpen] = useState(true);
  const [metricsOpen, setMetricsOpen] = useState(true);
  const metricsPanelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [inlineSelection, setInlineSelection] = useState<{ scope: string; id: string | null } | null>(null);
  const inlinePreviewRef = useRef<HTMLDivElement>(null);
  const inlineGestureRef = useRef(createHistoryScrollGesture());
  const expandedTitleId = useId();
  const expandedFrame = useRef<HTMLIFrameElement>(null);
  const recordingId = useId();
  const expandedChannelId = `${recordingId}-expanded`;
  const [copied, setCopied] = useState(false);
  const thinkRef = useRef<HTMLPreElement>(null);
  const stickBottomRef = useRef(true);
  const thinkLastTopRef = useRef(0);
  const answerRef = useRef<HTMLDivElement>(null);
  const answerStickRef = useRef(true);
  const answerLastTopRef = useRef(0);
  const currentModel = rerunConfig?.current;
  const previewModelName = currentModel
    ? rerunConfig.providers.find((provider) => provider.id === currentModel.providerId)?.models?.find((model) => model.id === currentModel.modelId)?.name ?? currentModel.modelId
    : cell.modelName.split(" · ")[1] ?? cell.modelName;
  const live = cell.status === "running" || cell.status === "warming_up";
  const attempts = useMemo(() => renderMode ? visualHistory(cell) : [], [renderMode, cell]);
  // A new attempt or run immediately restores the latest view without a stale frame.
  const inlineScope = `${cell.caseId}\0${cell.modelId}\0${attempts.at(-1)?.id ?? ""}\0${live}`;
  const inlineAttempt = inlineSelection?.scope === inlineScope ? attempts.find((attempt) => attempt.id === inlineSelection.id) : undefined;
  const cardResult = inlineAttempt ?? cell;
  const cardLive = !inlineAttempt && live;
  const metrics = cardResult.metrics;
  const displayMetrics = cardLive && cell.status === "running" ? (cell.liveMetrics ?? metrics) : metrics;

  const selectedStage = cardResult.stages?.[selectedStageIndex ?? cardResult.activeStage ?? -1];
  const recording = useCanvasRecording(`${cardResult.modelName}${selectedStage ? `-${selectedStage.title}` : ""}`);
  const resetRecording = recording.reset;
  const shownThinking = selectedStage?.thinkingText ?? cardResult.thinkingText;
  const shownAnswer = selectedStage?.answerText ?? cardResult.answerText;
  const thinkingMetrics = cardResult.stages?.length ? selectedStage?.metrics : displayMetrics;
  const visualCode = useMemo(() => {
    if (!renderMode) return null;
    if (cardResult.stages?.length) {
      if (selectedStageIndex != null) return selectedStage?.code ?? null;
      return [...cardResult.stages].reverse().find((stage) => stage.code)?.code ?? null;
    }
    return extractVisualCode(shownAnswer, renderMode);
  }, [cardResult.stages, selectedStageIndex, selectedStage, shownAnswer, renderMode]);
  const peers = comparisonCells.filter((other) => other.caseId === cell.caseId && other.modelId !== cell.modelId);
  const showComparison = comparing && peers.length > 0;
  const selectedAttempt = attempts.find((attempt) => attempt.id === selectedAttemptId);
  const expandedResult = selectedAttempt ?? cell;
  const expandedAnswer = selectedAttempt?.answerText ?? (inlineAttempt ? cell.answerText : shownAnswer);
  const expandedCode = selectedAttempt && renderMode
    ? selectedAttempt.stages?.length
      ? [...selectedAttempt.stages].reverse().find((stage) => stage.code)?.code ?? null
      : extractVisualCode(selectedAttempt.answerText, renderMode)
    : inlineAttempt && renderMode
      ? cell.stages?.length
        ? [...cell.stages].reverse().find((stage) => stage.code)?.code ?? null
        : extractVisualCode(cell.answerText, renderMode)
      : visualCode;
  const expandedAttemptKey = selectedAttempt?.id ?? (live ? "live" : attempts.at(-1)?.id ?? "latest");
  const canExpand = renderMode ? !!visualCode || attempts.length > 0 : !!shownAnswer;
  const recordingKey = `${cell.caseId}\0${cell.modelId}\0${selectedStageIndex ?? cell.activeStage ?? -1}\0${selectedAttemptId ?? "latest"}\0${inlineAttempt?.id ?? "latest"}\0${expanded ? expandedCode : visualCode}`;
  const prevRecordingKey = useRef(recordingKey);
  const inlineHistorySize = attempts.length + (live ? 1 : 0);
  const inlineNavigation = useRef({ attempts, scope: inlineScope, index: 0, size: 0, blocked: false });
  inlineNavigation.current = {
    attempts, scope: inlineScope,
    index: inlineAttempt ? attempts.findIndex((attempt) => attempt.id === inlineAttempt.id) : inlineHistorySize - 1,
    size: inlineHistorySize,
    blocked: expanded || viewMode !== "preview" || recording.isCapturing || recording.isBusy,
  };
  const selectInlineIndex = useCallback((index: number) => {
    const state = inlineNavigation.current;
    if (state.blocked || state.size < 2) return;
    const next = Math.max(0, Math.min(index, state.size - 1));
    if (next === state.index) return;
    state.index = next;
    setInlineSelection({ scope: state.scope, id: next === state.size - 1 ? null : state.attempts[next].id });
    setSelectedStageIndex(null);
  }, []);
  const onInlineHistoryScroll = useCallback((delta: number) => {
    if (inlineNavigation.current.blocked) return;
    const direction = inlineGestureRef.current(delta, performance.now());
    if (direction) selectInlineIndex(inlineNavigation.current.index + direction);
  }, [selectInlineIndex]);

  useEffect(() => {
    const element = inlinePreviewRef.current;
    if (!element || !renderMode || inlineHistorySize < 2 || viewMode !== "preview") return;
    let lastY: number | null = null;
    let touchDelta = 0;
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || inlineNavigation.current.blocked) return;
      event.preventDefault();
      onInlineHistoryScroll(event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1));
    };
    const onTouchStart = (event: TouchEvent) => { lastY = event.touches.length === 1 ? event.touches[0].screenY : null; touchDelta = 0; };
    const onTouchMove = (event: TouchEvent) => {
      if (lastY === null || event.touches.length !== 1 || event.defaultPrevented || inlineNavigation.current.blocked) return;
      const y = event.touches[0].screenY, delta = lastY - y;
      lastY = y;
      event.preventDefault();
      touchDelta += delta;
    };
    const onTouchEnd = () => { if (touchDelta) onInlineHistoryScroll(touchDelta); lastY = null; touchDelta = 0; };
    const onTouchCancel = () => { lastY = null; touchDelta = 0; };
    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    element.addEventListener("touchend", onTouchEnd);
    element.addEventListener("touchcancel", onTouchCancel);
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("touchend", onTouchEnd);
      element.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [renderMode, inlineHistorySize, viewMode, onInlineHistoryScroll]);

  useEffect(() => {
    if (prevRecordingKey.current === recordingKey) return;
    prevRecordingKey.current = recordingKey;
    resetRecording();
  }, [recordingKey, resetRecording]);

  useEffect(() => {
    if (!cardResult.stages?.length) setSelectedStageIndex(null);
  }, [cardResult.stages?.length]);

  useEffect(() => {
    if (cardResult.status === "completed" && renderMode && visualCode) {
      setViewMode("preview");
      setThinkOpen(false);
    }
  }, [cardResult.status, renderMode, visualCode]);

  useEffect(() => {
    const el = thinkRef.current;
    if (!el || !cardLive || !stickBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
    thinkLastTopRef.current = el.scrollTop;
  }, [shownThinking, cardLive]);

  useEffect(() => {
    if (!shownThinking) {
      stickBottomRef.current = true;
      thinkLastTopRef.current = 0;
    }
  }, [shownThinking]);

  useEffect(() => {
    const el = answerRef.current;
    if (!el || !cardLive || !answerStickRef.current) return;
    el.scrollTop = el.scrollHeight;
    answerLastTopRef.current = el.scrollTop;
  }, [shownAnswer, cardLive]);

  useEffect(() => {
    if (!shownAnswer) {
      answerStickRef.current = true;
      answerLastTopRef.current = 0;
    }
  }, [shownAnswer]);

  useEffect(() => {
    if (cardLive) setThinkOpen(true);
  }, [cardLive]);

  useEffect(() => {
    if (!expanded || recording.isCapturing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [expanded, recording.isCapturing]);

  async function copyAnswer(text = visualCode ?? shownAnswer) {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  return (
    <>
      <article className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-card">
        <ModelCardHeader
          cell={cell}
          engine={engine}
          rerunConfig={rerunConfig}
          onRun={onRun}
          onStop={onStop}
          runDisabled={runDisabled || recording.isCapturing || recording.isBusy}
          onAdd={onAdd}
          onRemove={recording.isCapturing || recording.isBusy ? undefined : onRemove}
          addDisabled={addDisabled || recording.isCapturing || recording.isBusy}
          dragHandle={recording.isCapturing ? undefined : dragHandle}
        />

        {/* 醒目的 KPI 指标砖区域 */}
        <div className={`bg-surface/30 px-3.5 dark:bg-black/15 ${metricsOpen ? "py-3.5" : "py-2"}`}>
          <button
            type="button"
            aria-expanded={metricsOpen}
            aria-controls={metricsPanelId}
            aria-label={metricsOpen ? "收起性能指标" : "展开性能指标"}
            onClick={() => setMetricsOpen((open) => !open)}
            className={`flex w-full items-center justify-between text-xs font-medium text-fg-muted transition-colors hover:text-fg-strong ${metricsOpen ? "mb-2.5" : ""}`}
          >
            <span>性能指标</span>
            <ChevronDown size={14} className={`transition-transform ${metricsOpen ? "" : "-rotate-90"}`} />
          </button>
          <div id={metricsPanelId} hidden={!metricsOpen}>
            <MetricsGrid
              metrics={displayMetrics}
              liveTtftMs={inlineAttempt ? null : cell.liveTtftMs}
              live={cardLive && cell.status === "running"}
              isLocal={isLocal}
              compact={compact}
              hotTtft={!inlineAttempt && highlightTtft}
              hotDecode={!inlineAttempt && highlightDecode}
              hotPrefill={!inlineAttempt && highlightPrefill}
            />
          </div>
          {cardResult.status === "warming_up" && (
            <p className="pt-2 text-xs text-amber-700 dark:text-amber-200/80">正在预热显存…</p>
          )}
          {cardResult.errorMessage && (
            <p className="pt-2 text-xs leading-5 text-rose-600 dark:text-rose-300">{cardResult.errorMessage}</p>
          )}
        </div>

        {/* 思考过程与正文/画面输出：独立圆角容器，清晰区分 */}
        <div className="flex flex-1 flex-col gap-3 border-t border-line/80 p-3.5 dark:border-white/[0.06]">
          {!!cardResult.stages?.length && (
            <div className="rounded-xl border border-line bg-surface/50 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
                <span>规划执行 · {cardResult.stages.length > 1 ? "3 个生成阶段" : "正在规划"}</span>
                <span>指标包含规划与各阶段请求</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {cardResult.stages.map((stage, index) => (
                  <button
                    key={index}
                    type="button"
                    disabled={stage.status === "pending" || recording.isCapturing || recording.isBusy}
                    onClick={() => setSelectedStageIndex(index === cardResult.activeStage ? null : index)}
                    className={`rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors disabled:opacity-40 ${
                      index === (selectedStageIndex ?? cardResult.activeStage)
                        ? "border-accent bg-accent/10 text-accent-text"
                        : "border-line text-fg-muted hover:text-fg-strong"
                    }`}
                  >
                    <span>{index === 0 ? "规划" : `阶段 ${index}`} · {stage.title}</span>
                    <span className="ml-2 text-fg-faint">
                      {{ pending: "等待", running: "进行中", completed: "完成", error: "失败", aborted: "已停止" }[stage.status]}
                      {stage.metrics ? ` · ${fmtMs(stage.metrics.totalMs)}` : ""}
                    </span>
                  </button>
                ))}
              </div>
              {selectedStage && <p className="mt-2 text-xs leading-5 text-fg-muted">{selectedStage.task}</p>}
              {selectedStage?.errorMessage && <p className="mt-1 text-xs text-rose-600 dark:text-rose-300">{selectedStage.errorMessage}</p>}
            </div>
          )}
          {shownThinking && (
            <div className="overflow-hidden rounded-xl border border-line/80 border-l-2 border-l-amber-400/75 bg-surface/60 dark:border-white/[0.08] dark:border-l-amber-400/60 dark:bg-black/25">
              <button
                type="button"
                onClick={() => setThinkOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 border-b border-line/60 bg-surface/80 px-3.5 py-2 text-left text-xs transition-colors hover:text-fg-strong dark:border-white/[0.06] dark:bg-white/[0.03]"
              >
                <span className="inline-flex items-center gap-2 font-medium text-fg-muted">
                  <Brain size={13} className="text-amber-500 dark:text-amber-300" />
                  <span>思考过程</span>
                  <span className="font-mono text-[11px] font-normal tabular-nums text-fg-faint">
                    {thinkingMetrics?.thinkingMs != null ? fmtMs(thinkingMetrics.thinkingMs) : ""}
                    {thinkingMetrics?.thinkingTokens
                      ? `${thinkingMetrics?.thinkingMs != null ? " · " : ""}${thinkingMetrics.tokenCountSource === "estimated" ? "~" : ""}${thinkingMetrics.thinkingTokens} tok`
                      : ""}
                  </span>
                </span>
                <ChevronDown size={14} className={`text-fg-faint transition-transform ${thinkOpen ? "" : "-rotate-90"}`} />
              </button>
              {thinkOpen && (
                <pre
                  ref={thinkRef}
                  onScroll={(event) => {
                    const el = event.currentTarget;
                    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
                    if (el.scrollTop < thinkLastTopRef.current - 2 && gap > 24) {
                      stickBottomRef.current = false;
                    } else if (gap < 32) {
                      stickBottomRef.current = true;
                    }
                    thinkLastTopRef.current = el.scrollTop;
                  }}
                  className="max-h-44 overflow-auto whitespace-pre-wrap px-3.5 py-3 font-mono text-xs leading-6 text-fg-muted"
                >
                  {shownThinking}
                </pre>
              )}
            </div>
          )}

          <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-accent/25 bg-panel shadow-sm dark:border-accent/20 dark:bg-white/[0.03]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line/70 bg-accent/[0.04] px-3.5 py-2 dark:border-white/[0.06] dark:bg-accent/[0.06]">
              <span className="inline-flex min-w-0 max-w-full flex-1 basis-64 items-center gap-2 text-xs font-medium text-fg-strong">
                <MessageSquareText size={13} className="shrink-0 text-accent" />
                <span className="shrink-0">{renderMode === "svg" ? "SVG 画布" : renderMode === "3d" ? "3D 交互预览" : renderMode === "html" ? "HTML 预览" : "正文输出"}</span>
                {renderMode && <PreviewModelName name={previewModelName} />}
              </span>
              <div className="flex shrink-0 flex-wrap items-center gap-0.5" data-export-ignore="true">
                {canExpand && (
                  <button
                    type="button"
                    disabled={recording.isCapturing}
                    onClick={() => { setComparing(false); setSelectedAttemptId(inlineAttempt?.id ?? null); setExpanded(true); }}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong dark:hover:bg-white/[0.06]"
                  >
                    <Maximize2 size={11} /> 放大
                  </button>
                )}
                {renderMode && (
                  <button
                    type="button"
                    disabled={recording.isCapturing || recording.isBusy}
                    onClick={() => setViewMode((v) => (v === "preview" ? "source" : "preview"))}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong dark:hover:bg-white/[0.06]"
                  >
                    {viewMode === "preview" ? <Code2 size={11} /> : <Eye size={11} />}
                    {viewMode === "preview" ? "源码" : "画面"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void copyAnswer()}
                  disabled={!shownAnswer && !visualCode}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong disabled:opacity-30 dark:hover:bg-white/[0.06]"
                >
                  {copied ? <Check size={11} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={11} />}
                  {copied ? "已复制" : "复制"}
                </button>
              </div>
            </div>

            <div ref={inlinePreviewRef} role={renderMode ? "region" : undefined}
              aria-label={renderMode ? `${previewModelName} 的预览运行记录` : undefined}
              tabIndex={renderMode && inlineHistorySize > 1 ? 0 : undefined}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget || !renderMode || viewMode !== "preview") return;
                if (["ArrowUp", "PageUp", "ArrowDown", "PageDown", "Home", "End"].includes(event.key)) {
                  event.preventDefault();
                  selectInlineIndex(event.key === "Home" ? 0 : event.key === "End" ? inlineHistorySize - 1 : inlineNavigation.current.index + (["ArrowUp", "PageUp"].includes(event.key) ? -1 : 1));
                }
              }}
              className={`min-h-40 flex-1 ${viewMode === "preview" && renderMode && visualCode && (!cardLive || !!cardResult.stages?.length) ? "" : "p-3.5"}`}>
              {viewMode === "source" ? (
                <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-all rounded-xl border border-line bg-surface/60 p-3 font-mono text-xs leading-6 text-fg dark:bg-ink/70">
                  {shownAnswer || visualCode || (live ? "…" : "")}
                </pre>
              ) : renderMode && visualCode && (!cardLive || !!cardResult.stages?.length) ? (
                <VisualStage mode={renderMode} code={visualCode}
                  onHistoryScroll={inlineHistorySize > 1 ? onInlineHistoryScroll : undefined} historyTouchOnEnd />
              ) : (
                <div
                  ref={answerRef}
                  onScroll={(event) => {
                    const el = event.currentTarget;
                    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
                    if (el.scrollTop < answerLastTopRef.current - 2 && gap > 24) {
                      answerStickRef.current = false;
                    } else if (gap < 32) {
                      answerStickRef.current = true;
                    }
                    answerLastTopRef.current = el.scrollTop;
                  }}
                  className="md-body max-h-80 overflow-auto pr-1 text-fg-strong"
                >
                  {shownAnswer ? (
                    renderMode && cardLive ? (
                      <pre className="whitespace-pre-wrap break-all rounded-xl border border-line bg-surface/50 p-3 font-mono text-xs leading-5 text-fg-muted dark:bg-ink/60">
                        {shownAnswer}
                      </pre>
                    ) : (
                      <div className="mp-reading-column">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{shownAnswer}</ReactMarkdown>
                      </div>
                    )
                  ) : (
                    <span className="text-sm text-fg-faint">{cardResult.errorMessage || (cardLive ? "生成中…" : cardResult.status === "aborted" ? "已停止" : "暂无输出")}</span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </article>

      {expanded && canExpand && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm dark:bg-black/75"
          onClick={() => { if (!recording.isCapturing) setExpanded(false); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={expandedTitleId}
            className={`flex w-full flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-popover ${
              showComparison ? "h-[88vh] max-w-[96vw]" : renderMode ? "h-[88vh] max-w-7xl" : "max-h-[86vh] max-w-4xl"
            }`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-fg-strong">
                <span id={expandedTitleId}>{showComparison ? `结果对比 · ${peers.length + 1} 张卡片` : expandedResult.modelName}</span>
                <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] font-normal text-fg-muted">
                  {renderMode ? renderMode.toUpperCase() : "正文输出"}
                </span>
                {(renderMode === "3d" || renderMode === "html") && !showComparison && expandedCode && <RecordingControls recording={recording} kind={renderMode === "html" ? "html" : "canvas"} disabled={!selectedAttempt && live}
                  onStart={() => recording.start(expandedFrame.current ? { iframe: expandedFrame.current, channelId: expandedChannelId, kind: renderMode === "html" ? "html" : "canvas" } : null)} />}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {peers.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={showComparison}
                    disabled={recording.isCapturing || recording.isBusy}
                    onClick={() => setComparing((value) => !value)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors disabled:opacity-40 ${showComparison ? "border-accent/40 bg-accent/10 text-accent-text" : "border-line text-fg-muted hover:border-fg-faint hover:text-fg-strong"}`}
                  >
                    <Columns2 size={12} />
                    {showComparison ? "单独查看" : "对比"}
                  </button>
                )}
                {!showComparison && <button
                  type="button"
                  onClick={() => void copyAnswer(expandedCode ?? expandedAnswer)}
                  className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-fg-faint hover:text-fg-strong"
                >
                  {copied ? <Check size={12} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={12} />}
                  {copied ? "已复制" : "复制"}
                </button>}
                <button
                  type="button"
                  aria-label="关闭放大预览"
                  disabled={recording.isCapturing}
                  onClick={() => setExpanded(false)}
                  className="rounded-lg p-1 text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="flex min-h-0 flex-1">
              {renderMode && (historyOpen ? (
                <VisualHistorySidebar attempts={attempts} mode={renderMode} selectedId={selectedAttemptId} live={live}
                  disabled={recording.isCapturing || recording.isBusy}
                  onSelect={setSelectedAttemptId} onHide={() => setHistoryOpen(false)} />
              ) : (
                <div className="w-10 shrink-0 border-r border-line bg-surface/60">
                  <div className="flex min-h-12 items-center justify-center border-b border-line">
                    <button type="button" aria-label="显示运行记录" title="显示运行记录" aria-expanded="false"
                      disabled={recording.isCapturing || recording.isBusy} onClick={() => setHistoryOpen(true)}
                      className="rounded-md p-1.5 text-fg-muted transition-colors hover:bg-panel hover:text-fg-strong disabled:opacity-40">
                      <PanelLeftOpen size={14} />
                    </button>
                  </div>
                </div>
              ))}
              <div data-preview-content className="flex min-h-0 min-w-0 flex-1 flex-col">
                {showComparison ? (
                  <div className="min-h-0 flex-1 overflow-auto bg-surface/40 p-3">
                    <div className="grid min-h-full auto-rows-[minmax(320px,1fr)] grid-cols-1 gap-3 lg:grid-cols-2">
                      {[cell, ...peers].map((item) => {
                        const isCurrent = item.modelId === cell.modelId;
                        if (!isCurrent && renderMode) {
                          return <VisualComparisonHistory key={item.modelId} cell={item} mode={renderMode} />;
                        }
                        const code = isCurrent ? expandedCode : !renderMode ? null : item.stages?.length
                          ? [...item.stages].reverse().find((stage) => stage.code)?.code ?? null
                          : extractVisualCode(item.answerText, renderMode);
                        const answer = isCurrent ? expandedAnswer : item.answerText;
                        const generating = item.status === "running" || item.status === "warming_up";
                        return (
                          <section key={item.modelId} aria-label={item.modelName}
                            className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border bg-panel ${isCurrent ? "border-accent/40" : "border-line"}`}>
                            <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
                              <span className="min-w-0 truncate text-xs font-medium text-fg-strong" title={isCurrent ? expandedResult.modelName : item.modelName}>{isCurrent ? expandedResult.modelName : item.modelName}</span>
                              {isCurrent && <span className="shrink-0 text-[11px] text-accent-text">当前</span>}
                            </div>
                            <div className="min-h-0 flex-1 overflow-auto">
                              {renderMode && code ? (
                                <VisualStage key={isCurrent ? expandedAttemptKey : item.modelId} mode={renderMode} code={code} fullHeight />
                              ) : !renderMode && answer ? (
                                <div className="md-body p-4 text-fg-strong"><ReactMarkdown remarkPlugins={[remarkGfm]}>{answer}</ReactMarkdown></div>
                              ) : (
                                <div className="flex h-full items-center justify-center p-4 text-sm text-fg-muted">
                                  {generating ? "生成中…" : item.status === "error" ? item.errorMessage || "生成失败" : item.status === "pending" ? "等待运行" : item.status === "aborted" ? "已停止" : "暂无可预览的输出"}
                                </div>
                              )}
                            </div>
                          </section>
                        );
                      })}
                    </div>
                  </div>
                ) : renderMode && expandedCode ? (
                  <div className="min-h-0 flex-1 overflow-hidden">
                    <VisualStage key={expandedAttemptKey} mode={renderMode} code={expandedCode} fullHeight recordingFrame={expandedFrame} recordingChannelId={expandedChannelId} />
                  </div>
                ) : renderMode ? (
                  <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6 text-sm text-fg-muted">
                    {expandedResult.errorMessage || (!selectedAttempt && live ? "最新运行正在生成，可在左侧查看之前的结果…" : "本次运行没有生成可预览的画面")}
                  </div>
                ) : (
                  <div className="md-body min-h-0 flex-1 overflow-auto px-6 py-5 text-fg-strong">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{shownAnswer}</ReactMarkdown>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
