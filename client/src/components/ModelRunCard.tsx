import type { RunCellView } from "@shared/runEvents";
import type { InferenceEngine, VisualRenderMode, VisualRetryRequest, VisualRunAttempt, VisualRuntimeDiagnostic } from "@shared/types";
import { Brain, Check, ChevronDown, Code2, Columns2, Copy, Eye, Maximize2, MessageSquareText, PanelLeftOpen, RotateCcw, Upload, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { extractVisualCode, fmtMs } from "../lib/format";
import { VisualStage } from "./VisualStage";
import { createHistoryScrollGesture } from "@shared/historyScroll";
import { buildVisualExportFile } from "@shared/visualCode";
import { groupVisualAttempts, visualHistory, type VisualAttemptGroup } from "@shared/visualHistory";
import { classifyVisualRuntimeError } from "@shared/visualRetry";
import { VisualHistorySidebar } from "./VisualHistorySidebar";
import { VisualComparisonHistory } from "./VisualComparisonHistory";
import { ModelCardHeader, type CardRerunConfig, type CardRerunSelection } from "./ModelCardHeader";
import { MetricsGrid } from "./MetricsGrid";
import { RecordingControls } from "./RecordingControls";
import { useCanvasRecording } from "../lib/useCanvasRecording";
import { VisualRetryDialog } from "./VisualRetryDialog";
import { VisualVersionComparison } from "./VisualVersionComparison";
import { VisualVersionSelect } from "./VisualVersionSelect";
import type { PreviewViewport } from "./ScaledVisualStage";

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
  onRetry?: (request: VisualRetryRequest) => void;
  onStop?: () => void;
  runDisabled?: boolean;
  onAdd?: (selection: CardRerunSelection) => void;
  onRemove?: () => void;
  addDisabled?: boolean;
  dragHandle?: ReactNode;
  backgroundSuspended?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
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
  onRetry,
  onStop,
  runDisabled,
  onAdd,
  onRemove,
  addDisabled,
  dragHandle,
  backgroundSuspended,
  onExpandedChange,
}: Props) {
  const [stageSelection, setStageSelection] = useState<{ scope: string; index: number } | null>(null);
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [thinkOpen, setThinkOpen] = useState(true);
  const [metricsOpen, setMetricsOpen] = useState(true);
  const metricsPanelId = useId();
  const [expanded, setExpanded] = useState(false);
  const onExpandedChangeRef = useRef(onExpandedChange);
  onExpandedChangeRef.current = onExpandedChange;
  useEffect(() => {
    onExpandedChangeRef.current?.(expanded);
  }, [expanded]);
  useEffect(() => () => {
    onExpandedChangeRef.current?.(false);
  }, []);
  const inlineSuspended = expanded || !!backgroundSuspended;
  const [comparing, setComparing] = useState(false);
  const [versionComparison, setVersionComparison] = useState<{ scope: string; ids: string[]; viewport: PreviewViewport } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [attemptSelection, setAttemptSelection] = useState<{ scope: string; id: string | null } | null>(null);
  const [retrySource, setRetrySource] = useState<{ attempt: VisualRunAttempt; stageIndex?: number; diagnostics: VisualRuntimeDiagnostic[] } | null>(null);
  const [previewErrors, setPreviewErrors] = useState<{ code: string; diagnostics: VisualRuntimeDiagnostic[] } | null>(null);
  const inlinePreviewRef = useRef<HTMLDivElement>(null);
  const inlineGestureRef = useRef(createHistoryScrollGesture());
  const expandedTitleId = useId();
  const expandedFrame = useRef<HTMLIFrameElement>(null);
  const expandedViewportRef = useRef<HTMLDivElement>(null);
  const recordingId = useId();
  const expandedChannelId = `${recordingId}-expanded`;
  const [copied, setCopied] = useState(false);
  const [exported, setExported] = useState(false);
  const exportTimerRef = useRef<number | null>(null);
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
  const live = cell.status === "running" || cell.status === "warming_up" || cell.status === "pending";
  const attempts = useMemo(() => renderMode ? visualHistory(cell) : [], [renderMode, cell]);
  const attemptGroups = useMemo(() => groupVisualAttempts(attempts), [attempts]);
  // A new attempt or run immediately restores the latest view without a stale frame.
  const selectionScope = `${cell.caseId}\0${cell.modelId}\0${attempts.at(-1)?.id ?? ""}\0${live}`;
  const selectedAttempt = attemptSelection?.scope === selectionScope ? attempts.find((attempt) => attempt.id === attemptSelection.id) : undefined;
  const selectedAttemptId = selectedAttempt?.id ?? null;
  const stageScope = `${selectionScope}\0${selectedAttemptId ?? "latest"}`;
  const selectedStageIndex = stageSelection?.scope === stageScope ? stageSelection.index : null;
  const selectStage = (index: number | null) => setStageSelection(index == null ? null : { scope: stageScope, index });
  const selectAttempt = (id: string | null) => {
    setAttemptSelection({ scope: selectionScope, id });
    setStageSelection(null);
    setVersionComparison(null);
  };
  const compareVersions = (group: VisualAttemptGroup) => {
    const previous = group.versions.find((version) => version.id === selectedAttemptId && version.id !== group.latest.id)
      ?? group.versions.filter((version) => version.id !== group.latest.id).at(-1)
      ?? attempts.filter((version) => version.id !== group.latest.id).at(-1);
    if (!previous) return;
    const rect = expandedFrame.current?.getBoundingClientRect() ?? expandedViewportRef.current?.getBoundingClientRect();
    const viewport = versionComparison?.scope === selectionScope ? versionComparison.viewport
      : { width: Math.round(rect?.width || 1024), height: Math.round(rect?.height || 640) };
    selectAttempt(group.latest.id === attempts.at(-1)?.id && !live ? null : group.latest.id);
    setComparing(false);
    setVersionComparison({ scope: selectionScope, ids: [group.latest.id, previous.id], viewport });
    setHistoryOpen(false);
    setExpanded(true);
  };
  const cardResult = selectedAttempt ?? cell;
  const selectedGroup = selectedAttempt ? attemptGroups.find((group) => group.versions.some((version) => version.id === selectedAttempt.id)) : undefined;
  const viewingPreviousVersion = selectedAttempt && selectedGroup && selectedAttempt.id !== selectedGroup.latest.id;
  const cardLive = !selectedAttempt && live;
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
  const onRuntimeError = useCallback((message: string) => {
    if (!visualCode) return;
    const diagnostic = classifyVisualRuntimeError(message);
    setPreviewErrors((previous) => ({
      code: visualCode,
      diagnostics: [...new Set([...(previous?.code === visualCode ? previous.diagnostics : []), diagnostic])],
    }));
  }, [visualCode]);
  const retryAttempt = selectedAttempt ?? attempts.at(-1);
  const retryProvider = rerunConfig?.providers.find((provider) => provider.id === rerunConfig.current.providerId);
  const retryDestination = retryProvider?.endpointFingerprint && rerunConfig ? {
    providerId: retryProvider.id,
    modelId: rerunConfig.current.modelId,
    endpointFingerprint: retryProvider.endpointFingerprint,
  } : undefined;
  const peers = comparisonCells.filter((other) => other.caseId === cell.caseId && other.modelId !== cell.modelId);
  const showVersionComparison = !!renderMode && versionComparison?.scope === selectionScope && attempts.length > 1;
  const showComparison = comparing && peers.length > 0 && !showVersionComparison;
  const showAnyComparison = showComparison || showVersionComparison;
  const selectComparisonVersions = (ids: string[]) => setVersionComparison((previous) => previous
    ? { ...previous, ids: [...new Set(ids)].filter((id) => attempts.some((attempt) => attempt.id === id)).slice(0, 4) } : null);
  // Both views follow the same attempt and stage, including the live rerun.
  const expandedResult = cardResult;
  const expandedAnswer = shownAnswer;
  const expandedCode = visualCode;
  const expandedAttemptKey = selectedAttempt?.id ?? (live ? "live" : attempts.at(-1)?.id ?? "latest");
  const canExpand = renderMode ? live || !!visualCode || attempts.length > 0 : !!shownAnswer;
  const recordingKey = `${cell.caseId}\0${cell.modelId}\0${selectedStageIndex ?? cell.activeStage ?? -1}\0${selectedAttemptId ?? "latest"}\0${expanded ? expandedCode : visualCode}`;
  const prevRecordingKey = useRef(recordingKey);
  const inlineAttempts = attemptGroups.map((group) => group.latest);
  const inlineHistorySize = inlineAttempts.length + (live ? 1 : 0);
  const inlineNavigation = useRef({ attempts: inlineAttempts, latestId: attempts.at(-1)?.id, live, scope: selectionScope, index: 0, size: 0, blocked: false });
  inlineNavigation.current = {
    attempts: inlineAttempts, latestId: attempts.at(-1)?.id, live, scope: selectionScope,
    index: selectedAttempt || !live ? attemptGroups.findIndex((group) => group.versions.some((version) => version.id === (selectedAttemptId ?? attempts.at(-1)?.id))) : inlineHistorySize - 1,
    size: inlineHistorySize,
    blocked: expanded || viewMode !== "preview" || recording.isCapturing || recording.isBusy,
  };
  const selectInlineIndex = useCallback((index: number) => {
    const state = inlineNavigation.current;
    if (state.blocked || state.size < 2) return;
    const next = Math.max(0, Math.min(index, state.size - 1));
    if (next === state.index) return;
    state.index = next;
    const attempt = state.attempts[next];
    setAttemptSelection({ scope: state.scope, id: !attempt || (!state.live && attempt.id === state.latestId) ? null : attempt.id });
    setStageSelection(null);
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
    if (!cardResult.stages?.length) setStageSelection(null);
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

  useEffect(() => {
    setExported(false);
  }, [expanded, expandedAttemptKey]);

  useEffect(() => () => {
    if (exportTimerRef.current != null) window.clearTimeout(exportTimerRef.current);
  }, []);

  async function copyAnswer(text = visualCode ?? shownAnswer) {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  function exportVisual() {
    if (!renderMode || !expandedCode) return;
    const label = `${expandedResult.modelName}${!selectedAttempt && selectedStage ? `-${selectedStage.title}` : ""}`;
    const { fileName, mimeType, content } = buildVisualExportFile(expandedCode, renderMode, label);
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setExported(true);
    if (exportTimerRef.current != null) window.clearTimeout(exportTimerRef.current);
    exportTimerRef.current = window.setTimeout(() => setExported(false), 1200);
  }

  const liveStage = cell.stages?.[cell.activeStage ?? -1];
  const liveStatus = cell.status === "pending" ? "等待运行"
    : cell.status === "warming_up" ? "预热中"
    : liveStage ? `${liveStage.kind === "planning" ? "正在规划" : `阶段 ${cell.activeStage}/3`} · ${liveStage.title}`
    : "生成中…";
  const liveMetrics = cell.liveMetrics ?? cell.metrics;
  const liveOutput = liveStage?.answerText || liveStage?.thinkingText || cell.answerText || cell.thinkingText;
  const runProgress = renderMode && live ? (
    <div aria-label="当前运行进度" className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent/[0.06] px-3 py-2 text-xs">
      <div className="min-w-0 text-accent-text">
        <span className="font-medium">最新运行 · {liveStatus}</span>
        {liveMetrics && <span className="ml-2 font-mono text-[11px] text-fg-muted">
          {fmtMs(liveMetrics.totalMs)} · 输出 {liveMetrics.answerTokens} tok · 思考 {liveMetrics.thinkingTokens} tok
        </span>}
        {selectedAttempt && <span className="ml-2 text-fg-muted">正在查看历史结果</span>}
      </div>
      {(selectedAttempt || selectedStageIndex != null) && (
        <button type="button" disabled={recording.isCapturing || recording.isBusy}
          onClick={() => selectAttempt(null)}
          className="shrink-0 rounded-md border border-accent/30 px-2 py-1 font-medium text-accent-text hover:bg-accent/10 disabled:opacity-40">
          返回正在运行
        </button>
      )}
    </div>
  ) : null;

  return (
    <>
      <article className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-card">
        <ModelCardHeader
          cell={cell}
          engine={engine}
          rerunConfig={rerunConfig}
          runLabel={renderMode && cell.status !== "pending" ? "再跑几次" : undefined}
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
              liveTtftMs={selectedAttempt ? null : cell.liveTtftMs}
              live={cardLive && cell.status === "running"}
              isLocal={isLocal}
              compact={compact}
              hotTtft={!selectedAttempt && highlightTtft}
              hotDecode={!selectedAttempt && highlightDecode}
              hotPrefill={!selectedAttempt && highlightPrefill}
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
          {runProgress}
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
                    onClick={() => selectStage(index === cardResult.activeStage ? null : index)}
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
                {viewingPreviousVersion && <button type="button"
                  disabled={recording.isCapturing || recording.isBusy}
                  onClick={() => selectAttempt(selectedGroup.latest.id === attempts.at(-1)?.id && !live ? null : selectedGroup.latest.id)}
                  className="rounded-md px-1.5 py-0.5 text-[11px] text-accent-text hover:bg-accent/10 disabled:opacity-40">返回最新版本</button>}
                {canExpand && (
                  <button
                    type="button"
                    disabled={recording.isCapturing}
                    onClick={() => { setComparing(false); setVersionComparison(null); setExpanded(true); }}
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
                {renderMode ? <button
                  type="button"
                  disabled={!onRetry || !retryAttempt || !retryDestination || live || runDisabled || recording.isCapturing || recording.isBusy}
                  onClick={() => retryAttempt && setRetrySource({
                    attempt: retryAttempt,
                    stageIndex: selectedStage?.kind === "generation" ? selectedStageIndex ?? undefined : undefined,
                    diagnostics: previewErrors?.code === visualCode ? previewErrors.diagnostics : [],
                  })}
                  title="将原始提示词和当前结果发给 AI，按所选原因继续修正"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong disabled:opacity-30 dark:hover:bg-white/[0.06]"
                ><RotateCcw size={11} />重试</button> : <button
                  type="button"
                  onClick={() => void copyAnswer()}
                  disabled={!shownAnswer && !visualCode}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong disabled:opacity-30 dark:hover:bg-white/[0.06]"
                >
                  {copied ? <Check size={11} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={11} />}
                  {copied ? "已复制" : "复制"}
                </button>}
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
                renderMode === "3d" && inlineSuspended ? (
                  <div className="flex h-[460px] w-full items-center justify-center bg-[#0b0f17] text-xs text-fg-faint">
                    预览弹窗已打开，已暂停后台 3D 渲染
                  </div>
                ) : (
                  <VisualStage mode={renderMode} code={visualCode} paused={inlineSuspended}
                    onHistoryScroll={inlineHistorySize > 1 ? onInlineHistoryScroll : undefined} historyTouchOnEnd onRuntimeError={onRuntimeError} />
                )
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
          className={`fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 dark:bg-black/80 ${showVersionComparison ? "p-2" : "p-4"}`}
          onClick={() => { if (!recording.isCapturing) setExpanded(false); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={expandedTitleId}
            style={showVersionComparison ? { width: "min(96vw, 1600px)", height: "92dvh" } : undefined}
            className={`flex w-full flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-popover ${
              showVersionComparison ? "max-h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)]" : showComparison ? "h-[88vh] max-w-[96vw]" : renderMode ? "h-[88vh] max-w-7xl" : "max-h-[86vh] max-w-4xl"
            }`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium text-fg-strong">
                <span id={expandedTitleId}>{showVersionComparison ? `版本对比 · ${expandedResult.modelName}` : showComparison ? `结果对比 · ${peers.length + 1} 张卡片` : expandedResult.modelName}</span>
                <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] font-normal text-fg-muted">
                  {renderMode ? renderMode.toUpperCase() : "正文输出"}
                </span>
                {showVersionComparison && versionComparison && <VisualVersionSelect versions={attempts} selectedIds={versionComparison.ids} onSelectionChange={selectComparisonVersions} />}
                {(renderMode === "3d" || renderMode === "html") && !showAnyComparison && expandedCode && <RecordingControls recording={recording} kind={renderMode === "html" ? "html" : "canvas"} disabled={!selectedAttempt && live}
                  onStart={() => recording.start(expandedFrame.current ? { iframe: expandedFrame.current, channelId: expandedChannelId, kind: renderMode === "html" ? "html" : "canvas" } : null)} />}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {showVersionComparison && <button type="button" onClick={() => setVersionComparison(null)}
                  className="rounded-lg border border-line px-2.5 py-1 text-xs text-fg-muted hover:text-fg-strong">返回预览</button>}
                {renderMode && attempts.length > 1 && !showAnyComparison && <button type="button"
                  disabled={recording.isCapturing || recording.isBusy}
                  onClick={() => {
                    const group = selectedGroup ?? attemptGroups.find((item) => item.latest.id === attempts.at(-1)?.id);
                    if (group) compareVersions(group);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-fg-muted hover:text-fg-strong disabled:opacity-40">
                  <Columns2 size={12} />版本对比
                </button>}
                {peers.length > 0 && !showVersionComparison && (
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
                {!showAnyComparison && (renderMode ? (
                  <button
                    type="button"
                    disabled={!expandedCode}
                    onClick={exportVisual}
                    title={renderMode === "svg" ? "导出 SVG 文件" : "导出单文件 HTML"}
                    className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-fg-faint hover:text-fg-strong disabled:opacity-40"
                  >
                    {exported ? <Check size={12} className="text-emerald-600 dark:text-emerald-400" /> : <Upload size={12} />}
                    {exported ? "已导出" : "导出"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void copyAnswer(expandedAnswer)}
                    className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-fg-faint hover:text-fg-strong"
                  >
                    {copied ? <Check size={12} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={12} />}
                    {copied ? "已复制" : "复制"}
                  </button>
                ))}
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
                <VisualHistorySidebar attempts={attempts} mode={renderMode} selectedId={selectedAttemptId} live={live} liveStatus={cell.status}
                  disabled={recording.isCapturing || recording.isBusy}
                  onSelect={selectAttempt} onCompareVersions={compareVersions} onHide={() => setHistoryOpen(false)} />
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
              <div ref={expandedViewportRef} data-preview-content className="flex min-h-0 min-w-0 flex-1 flex-col">
                {!showAnyComparison && runProgress && <div className="shrink-0 border-b border-line p-3">{runProgress}</div>}
                {showVersionComparison && renderMode && versionComparison ? (
                  <VisualVersionComparison mode={renderMode} versions={attempts} selectedIds={versionComparison.ids} viewport={versionComparison.viewport}
                    onSelectionChange={selectComparisonVersions} />
                ) : showComparison ? (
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
                                <VisualStage key={isCurrent ? expandedAttemptKey : item.modelId} mode={renderMode} code={code} fullHeight maxPixelRatio={renderMode === "3d" ? 1 : undefined} />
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
                    <VisualStage key={expandedAttemptKey} mode={renderMode} code={expandedCode} fullHeight recordingFrame={expandedFrame} recordingChannelId={expandedChannelId} onRuntimeError={onRuntimeError} />
                  </div>
                ) : renderMode ? (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto p-6 text-sm text-fg-muted">
                    <p>{expandedResult.errorMessage || (!selectedAttempt && live ? "当前运行尚未生成可预览的画面" : "本次运行没有生成可预览的画面")}</p>
                    {!selectedAttempt && live && liveOutput && (
                      <pre aria-label="当前运行实时输出" className="max-h-80 w-full overflow-auto whitespace-pre-wrap break-all rounded-xl border border-line bg-surface/60 p-4 font-mono text-xs leading-6">
                        {liveOutput.slice(-2000)}
                      </pre>
                    )}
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
      {retrySource && onRetry && retryProvider && retryDestination && <VisualRetryDialog
        key={JSON.stringify([retrySource.attempt.id, retryDestination])} {...retrySource}
        destination={retryDestination} provider={retryProvider} disabled={!!runDisabled || live}
        onRetry={(request) => {
          setThinkOpen(true);
          onRetry(request);
        }}
        onClose={() => setRetrySource(null)} />}
    </>
  );
}
