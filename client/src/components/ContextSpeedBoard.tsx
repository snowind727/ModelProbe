import type { RunCellView } from "@shared/runEvents";
import type { CaseModelRunResult, InferenceEngine } from "@shared/types";
import { Brain, Check, ChevronDown, Copy, FileText, Maximize2, MessageSquareText, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { fmtContextLabel, fmtMs } from "../lib/format";
import { ModelCardHeader, type CardRerunConfig, type CardRerunSelection } from "./ModelCardHeader";
import { MetricsGrid } from "./MetricsGrid";

export type SpeedCell = RunCellView;

type MetricTab = "decode" | "prefill" | "ttft" | "memory";

interface Props {
  cells: SpeedCell[];
  lengths: number[];
  attachmentNames?: string[];
  modelIds: string[];
  locals: Record<string, boolean>;
  engines?: Record<string, InferenceEngine | undefined>;
  rerunConfigs?: Record<string, CardRerunConfig | undefined>;
  manual?: boolean;
  running?: boolean;
  runningModelId?: string | null;
  onRunModel?: (modelId: string, selection?: CardRerunSelection) => void;
  onStopModel?: (modelId: string) => void;
}

const SERIES_COLORS = ["#0EA5E9", "#10B981", "#F59E0B", "#EC4899"];

const METRIC_TABS: Array<{ id: MetricTab; label: string; unit: string }> = [
  { id: "decode", label: "Token 输出速度", unit: "tok/s" },
  { id: "prefill", label: "预填充速度", unit: "tok/s" },
  { id: "ttft", label: "首字延迟", unit: "ms" },
  { id: "memory", label: "任务内存增量", unit: "MB" },
];

function extractMetric(cell: SpeedCell | undefined, tab: MetricTab): number | null {
  if (!cell?.metrics || cell.status !== "completed") return null;
  if (tab === "decode") return cell.metrics.decodeTokensPerSec;
  if (tab === "prefill") return cell.metrics.prefillTokensPerSec;
  if (tab === "ttft") return cell.metrics.ttftMs;
  if (tab === "memory") {
    return cell.metrics.processMemoryDeltaMb != null ? Math.max(0, cell.metrics.processMemoryDeltaMb) : null;
  }
  return null;
}

function formatAxisValue(value: number, tab: MetricTab): string {
  if (tab === "ttft") return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`;
  if (tab === "memory") return value >= 1024 ? `${(value / 1024).toFixed(1)}G` : `${Math.round(value)}M`;
  if (tab === "prefill") return `${Math.round(value)}`;
  return value.toFixed(0);
}

function formatPointValue(value: number, tab: MetricTab): string {
  if (tab === "ttft") return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`;
  if (tab === "memory") return value >= 1024 ? `+${(value / 1024).toFixed(2)}G` : `+${Math.round(value)}M`;
  if (tab === "prefill") return `${Math.round(value)}`;
  return value.toFixed(1);
}

const STATUS_TEXT: Record<CaseModelRunResult["status"], string> = {
  pending: "等待",
  warming_up: "预热中",
  running: "生成中",
  completed: "完成",
  error: "失败",
  aborted: "已停止",
};

export function ContextSpeedBoard({
  cells,
  lengths,
  attachmentNames,
  modelIds,
  locals,
  engines,
  rerunConfigs,
  manual,
  running,
  runningModelId,
  onRunModel,
  onStopModel,
}: Props) {
  const [tab, setTab] = useState<MetricTab>("decode");
  const isDocumentMode = lengths.length === 0;

  const modelMeta = useMemo(
    () =>
      modelIds.map((id, idx) => {
        const owned = cells.find((cell) => cell.modelId === id);
        return {
          id,
          name: owned?.modelName ?? id,
          isLocal: !!locals[id],
          engine: engines?.[id],
          color: SERIES_COLORS[idx % SERIES_COLORS.length],
        };
      }),
    [cells, modelIds, locals, engines],
  );

  const lookup = useMemo(() => {
    const map = new Map<string, SpeedCell>();
    for (const cell of cells) {
      if (cell.contextLength != null) {
        map.set(`${cell.contextLength}::${cell.modelId}`, cell);
      } else {
        map.set(`doc::${cell.modelId}`, cell);
      }
    }
    return map;
  }, [cells]);

  const bestByLength = useMemo(() => {
    const map = new Map<number, { ttft: number; decode: number; prefill: number; comparable: boolean }>();
    const targetKeys: Array<{ key: number; lookupPrefix: string }> = isDocumentMode
      ? [{ key: 0, lookupPrefix: "doc" }]
      : lengths.map((length) => ({ key: length, lookupPrefix: String(length) }));
    for (const { key, lookupPrefix } of targetKeys) {
      const finished = modelIds
        .map((id) => lookup.get(`${lookupPrefix}::${id}`))
        .filter((cell): cell is SpeedCell => !!cell?.metrics && cell.status === "completed");
      let ttft = Number.POSITIVE_INFINITY;
      let decode = -1;
      let prefill = -1;
      for (const cell of finished) {
        if (cell.metrics?.ttftMs != null) ttft = Math.min(ttft, cell.metrics.ttftMs);
        if (cell.metrics) decode = Math.max(decode, cell.metrics.decodeTokensPerSec);
        if (cell.metrics?.prefillTokensPerSec != null) prefill = Math.max(prefill, cell.metrics.prefillTokensPerSec);
      }
      map.set(key, { ttft, decode, prefill, comparable: finished.length > 1 });
    }
    return map;
  }, [lengths, isDocumentMode, modelIds, lookup]);

  const hasLocalModel = useMemo(() => modelMeta.some((model) => model.isLocal), [modelMeta]);
  const visibleTabs = useMemo(
    () => (hasLocalModel ? METRIC_TABS : METRIC_TABS.filter((item) => item.id !== "memory")),
    [hasLocalModel],
  );
  const activeTab: MetricTab = !hasLocalModel && tab === "memory" ? "decode" : tab;

  const series = useMemo(
    () =>
      modelMeta.map((model) => ({
        ...model,
        points: lengths.map((length) => ({
          length,
          value: extractMetric(lookup.get(`${length}::${model.id}`), activeTab),
        })),
      })),
    [modelMeta, lengths, lookup, activeTab],
  );

  const allValues = series.flatMap((s) => s.points.map((p) => p.value)).filter((v): v is number => v != null && Number.isFinite(v));
  const rawMax = allValues.length ? Math.max(...allValues) : 0;
  const maxY = rawMax > 0 ? rawMax * 1.15 : 10;

  const W = 720;
  const H = 240;
  const padL = 56;
  const padR = 24;
  const padT = 22;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xOf = (index: number) =>
    lengths.length <= 1 ? padL + plotW / 2 : padL + (index / (lengths.length - 1)) * plotW;
  const yOf = (value: number) => padT + plotH - (value / maxY) * plotH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    y: padT + plotH * (1 - ratio),
    label: formatAxisValue(maxY * ratio, activeTab),
  }));

  const currentTab = visibleTabs.find((item) => item.id === activeTab) ?? visibleTabs[0];

  return (
    <div className="space-y-4">
      {attachmentNames && attachmentNames.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-1">
          <span className="text-xs text-fg-faint">测试文档</span>
          {attachmentNames.map((fileName, idx) => (
            <span
              key={`${fileName}-${idx}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel px-2.5 py-1 text-xs text-fg-strong dark:border-white/[0.08]"
            >
              <FileText size={12} className="text-accent" />
              <span>{fileName}</span>
            </span>
          ))}
        </div>
      )}

      <div
        className={`grid gap-4 ${
          modelMeta.length <= 1
            ? "grid-cols-1"
            : modelMeta.length === 3
              ? "grid-cols-1 xl:grid-cols-3"
              : "grid-cols-1 xl:grid-cols-2"
        }`}
      >
        {modelMeta.map((model) => {
          const modelCells = isDocumentMode
            ? (() => {
                const cell = lookup.get(`doc::${model.id}`);
                return cell ? [{ length: 0, cell }] : [];
              })()
            : lengths
                .map((length) => ({ length, cell: lookup.get(`${length}::${model.id}`) }))
                .filter((item): item is { length: number; cell: SpeedCell } => !!item.cell);
          return (
            <SpeedModelCard
              key={model.id}
              name={model.name}
              isLocal={model.isLocal}
              engine={model.engine}
              rerunConfig={rerunConfigs?.[model.id]}
              color={model.color}
              compact={modelMeta.length > 1}
              items={modelCells}
              bestByLength={bestByLength}
              manual={manual}
              isThisRunning={runningModelId === model.id}
              runDisabled={!!running || (!!runningModelId && runningModelId !== model.id)}
              onRun={onRunModel ? (selection) => onRunModel(model.id, selection) : undefined}
              onStop={onStopModel ? () => onStopModel(model.id) : undefined}
            />
          );
        })}
      </div>

      {/* 下方：趋势折线图卡片（按上下文档位测速时显示） */}
      {!isDocumentMode && (
      <section className="rounded-2xl border border-line bg-panel p-5 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap rounded-xl border border-line bg-surface p-0.5 text-xs dark:border-white/[0.06] dark:bg-ink/80">
            {visibleTabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`rounded-lg px-3 py-1.5 transition-colors ${
                  activeTab === item.id
                    ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
                    : "text-fg-muted hover:text-fg-strong"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            {modelMeta.map((model) => (
              <div key={model.id} className="flex items-center gap-1.5 text-fg">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: model.color }} />
                <span className="max-w-[200px] truncate">{model.name}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-4">
          {allValues.length === 0 ? (
            <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-line bg-surface/40 text-xs text-fg-faint">
              {activeTab === "memory"
                ? "等待本地推理任务内存增量数据（云端模型不采集本机内存）"
                : `等待 ${currentTab.label} 数据生成…`}
            </div>
          ) : (
            <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full overflow-visible">
              {yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={padL}
                    x2={W - padR}
                    y1={tick.y}
                    y2={tick.y}
                    stroke="currentColor"
                    strokeOpacity={idx === 0 ? 0.16 : 0.08}
                    strokeDasharray={idx === 0 ? undefined : "3 4"}
                  />
                  <text
                    x={padL - 10}
                    y={tick.y}
                    textAnchor="end"
                    dominantBaseline="central"
                    className="fill-fg-faint font-mono text-[11px]"
                  >
                    {tick.label}
                  </text>
                </g>
              ))}

              {lengths.map((length, idx) => (
                <text
                  key={length}
                  x={xOf(idx)}
                  y={H - 10}
                  textAnchor="middle"
                  className="fill-fg-muted font-mono text-[11px]"
                >
                  {fmtContextLabel(length)}
                </text>
              ))}

              {series.map((s) => {
                const validCoords = s.points
                  .map((p, idx) => (p.value != null ? { x: xOf(idx), y: yOf(p.value), value: p.value } : null))
                  .filter((item): item is { x: number; y: number; value: number } => item != null);
                if (!validCoords.length) return null;
                const d = validCoords.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x} ${pt.y}`).join(" ");
                return (
                  <g key={s.id}>
                    {validCoords.length > 1 && (
                      <path
                        d={d}
                        fill="none"
                        stroke={s.color}
                        strokeWidth={2.25}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                    {validCoords.map((pt, idx) => (
                      <g key={idx}>
                        <circle cx={pt.x} cy={pt.y} r={4} fill={s.color} />
                        <text
                          x={pt.x}
                          y={pt.y - 10}
                          textAnchor="middle"
                          className="fill-fg-strong font-mono text-[10px]"
                        >
                          {formatPointValue(pt.value, activeTab)}
                        </text>
                      </g>
                    ))}
                  </g>
                );
              })}
            </svg>
          )}
        </div>
        {activeTab === "memory" && (
          <p className="mt-3 text-[11px] leading-5 text-fg-muted">
            请求期间采样峰值减去请求前基线；开启预热以排除模型加载。已缓存的 KV 和内存池复用不会产生新的增量，共享服务的其他请求也可能影响结果。标有 RSS 的结果使用常驻内存口径，旧采样记录建议重跑。
          </p>
        )}
      </section>
      )}
    </div>
  );
}

function SpeedModelCard({
  name,
  isLocal,
  engine,
  rerunConfig,
  color,
  compact,
  items,
  bestByLength,
  manual,
  isThisRunning,
  runDisabled,
  onRun,
  onStop,
}: {
  name: string;
  isLocal: boolean;
  engine?: InferenceEngine;
  rerunConfig?: CardRerunConfig;
  color: string;
  compact?: boolean;
  items: Array<{ length: number; cell: SpeedCell }>;
  bestByLength: Map<number, { ttft: number; decode: number; prefill: number; comparable: boolean }>;
  manual?: boolean;
  isThisRunning?: boolean;
  runDisabled?: boolean;
  onRun?: (selection?: CardRerunSelection) => void;
  onStop?: () => void;
}) {
  const thinkRef = useRef<HTMLPreElement>(null);
  const stickBottomRef = useRef(true);
  const thinkLastTopRef = useRef(0);
  const answerRef = useRef<HTMLDivElement>(null);
  const answerStickRef = useRef(true);
  const answerLastTopRef = useRef(0);
  const [thinkOpen, setThinkOpen] = useState(true);
  const [outputOpen, setOutputOpen] = useState(true);
  const [answerExpanded, setAnswerExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const liveItem = items.find((item) => item.cell.status === "running" || item.cell.status === "warming_up");
  const live = !!liveItem;
  const hasError = items.some((item) => item.cell.status === "error");
  const hasAborted = items.some((item) => item.cell.status === "aborted");
  const completedCount = items.filter((item) => item.cell.status === "completed").length;
  const allCompleted = items.length > 0 && completedCount === items.length;
  const hasStarted = items.some((item) => item.cell.status !== "pending");

  const activeCell = liveItem?.cell ?? [...items].reverse().find((item) => item.cell.thinkingText || item.cell.answerText)?.cell;
  const activeCellMetrics = activeCell
    ? activeCell.status === "running"
      ? (activeCell.liveMetrics ?? activeCell.metrics)
      : activeCell.metrics
    : undefined;

  useEffect(() => {
    const el = thinkRef.current;
    if (!el || !live || !stickBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
    thinkLastTopRef.current = el.scrollTop;
  }, [activeCell?.thinkingText, live]);

  useEffect(() => {
    if (!activeCell?.thinkingText) {
      stickBottomRef.current = true;
      thinkLastTopRef.current = 0;
    }
  }, [activeCell?.thinkingText]);

  useEffect(() => {
    const el = answerRef.current;
    if (!el || !live || !answerStickRef.current) return;
    el.scrollTop = el.scrollHeight;
    answerLastTopRef.current = el.scrollTop;
  }, [activeCell?.answerText, live]);

  useEffect(() => {
    if (!activeCell?.answerText) {
      answerStickRef.current = true;
      answerLastTopRef.current = 0;
    }
  }, [activeCell?.answerText]);

  // 每次新一轮测速开始或切换档位时，确保思考过程与正文输出默认展开
  useEffect(() => {
    if (live) {
      setThinkOpen(true);
      setOutputOpen(true);
    }
  }, [live, activeCell?.contextLength]);

  useEffect(() => {
    if (!answerExpanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAnswerExpanded(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [answerExpanded]);

  async function copyAnswer() {
    if (!activeCell?.answerText) return;
    await navigator.clipboard.writeText(activeCell.answerText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  const cardStatus: CaseModelRunResult["status"] = live
    ? liveItem.cell.status
    : allCompleted
      ? "completed"
      : hasError
        ? "error"
        : hasAborted
          ? "aborted"
          : "pending";

  const statusLabel =
    items.length > 1 && live
      ? `${fmtContextLabel(liveItem.length)} ${STATUS_TEXT[liveItem.cell.status]}`
      : items.length > 1 && completedCount > 0 && !allCompleted && !hasError
        ? `${completedCount}/${items.length}`
        : STATUS_TEXT[cardStatus];

  const singleTier = items.length === 1;

  return (
    <>
    <article className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-card">
      <ModelCardHeader
        cell={{
          modelName: name,
          status: cardStatus,
          attempt: liveItem?.cell.attempt,
          repeatCount: liveItem?.cell.repeatCount,
        }}
        engine={engine}
        rerunConfig={rerunConfig}
        statusLabel={statusLabel}
        liveColor={color}
        onRun={((manual || hasStarted) && !isThisRunning) ? onRun : undefined}
        onStop={onStop}
        runDisabled={runDisabled}
        runLabel={cardStatus === "error" ? "重试" : hasStarted ? "再跑几次" : "运行"}
      />

      {/* 醒目的 KPI 指标砖区域 */}
      <div className="space-y-3 bg-surface/30 p-3.5 dark:bg-black/15">
        {items.map(({ length, cell }) => {
          const metrics = cell.metrics;
          const displayMetrics = cell.status === "running" ? (cell.liveMetrics ?? metrics) : metrics;
          const best = bestByLength.get(length);
          const hotTtft = !!best?.comparable && metrics?.ttftMs === best.ttft;
          const hotDecode = !!best?.comparable && metrics?.decodeTokensPerSec === best.decode;
          const hotPrefill = !!best?.comparable && metrics?.prefillTokensPerSec != null && metrics.prefillTokensPerSec === best.prefill;
          const isTierLive = cell.status === "running" || cell.status === "warming_up";

          return (
            <div key={length} className={!singleTier ? "space-y-2" : undefined}>
              {!singleTier && (
                <div className="flex items-center justify-between px-0.5">
                  <div className="flex items-center gap-2">
                    <span className="rounded-md bg-accent/12 px-2 py-0.5 font-mono text-xs font-semibold text-accent-text dark:text-cyan-200">
                      {fmtContextLabel(length)}
                    </span>
                    <span className="font-mono text-[11px] text-fg-faint">{length.toLocaleString()} tok</span>
                  </div>
                  <span className="text-[11px] text-fg-muted">
                    {isTierLive && <span className="dot-live mr-1 inline-block h-1.5 w-1.5 rounded-full bg-accent align-middle" />}
                    {STATUS_TEXT[cell.status]}
                  </span>
                </div>
              )}
              <MetricsGrid
                metrics={displayMetrics}
                liveTtftMs={cell.liveTtftMs}
                live={cell.status === "running"}
                isLocal={isLocal}
                compact={compact}
                hotTtft={hotTtft}
                hotDecode={hotDecode}
                hotPrefill={hotPrefill}
              />
              {cell.status === "warming_up" && (
                <p className="pt-1.5 text-xs text-amber-700 dark:text-amber-200/80">正在预热显存…</p>
              )}
              {cell.errorMessage && (
                <p className="pt-1.5 text-xs leading-5 text-rose-600 dark:text-rose-300">{cell.errorMessage}</p>
              )}
            </div>
          );
        })}
      </div>

      {/* 思考过程与正文输出：独立圆角分区，边界清晰 */}
      {(activeCell?.thinkingText || activeCell?.answerText) && (
        <div className="space-y-3 border-t border-line/80 p-3.5 dark:border-white/[0.06]">
          {activeCell?.thinkingText && (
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
                    {[
                      activeCell.contextLength ? fmtContextLabel(activeCell.contextLength) : "",
                      activeCellMetrics?.thinkingMs != null ? fmtMs(activeCellMetrics.thinkingMs) : "",
                      activeCellMetrics?.thinkingTokens
                        ? `${activeCellMetrics.tokenCountSource === "estimated" ? "~" : ""}${activeCellMetrics.thinkingTokens} tok`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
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
                  {activeCell.thinkingText}
                </pre>
              )}
            </div>
          )}

          {activeCell?.answerText && (
            <div className="overflow-hidden rounded-xl border border-accent/25 bg-panel shadow-sm dark:border-accent/20 dark:bg-white/[0.03]">
              <div className="flex items-center justify-between gap-2 border-b border-line/70 bg-accent/[0.04] px-3.5 py-2 dark:border-white/[0.06] dark:bg-accent/[0.06]">
                <button
                  type="button"
                  onClick={() => setOutputOpen((v) => !v)}
                  className="inline-flex items-center gap-2 text-xs font-medium text-fg-strong"
                >
                  <MessageSquareText size={13} className="text-accent" />
                  <span>正文输出</span>
                  {activeCell.contextLength && (
                    <span className="rounded bg-panel/80 px-1.5 py-0.5 font-mono text-[10px] font-normal text-fg-muted dark:bg-white/[0.08]">
                      {fmtContextLabel(activeCell.contextLength)}
                    </span>
                  )}
                </button>
                <div className="flex items-center gap-1" data-export-ignore="true">
                  <button
                    type="button"
                    onClick={() => setAnswerExpanded(true)}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong dark:hover:bg-white/[0.06]"
                  >
                    <Maximize2 size={11} /> 放大
                  </button>
                  <button
                    type="button"
                    onClick={copyAnswer}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong dark:hover:bg-white/[0.06]"
                  >
                    {copied ? <Check size={11} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={11} />}
                    {copied ? "已复制" : "复制"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setOutputOpen((v) => !v)}
                    className="rounded-md p-0.5 text-fg-faint hover:text-fg-strong"
                  >
                    <ChevronDown size={14} className={`transition-transform ${outputOpen ? "" : "-rotate-90"}`} />
                  </button>
                </div>
              </div>
              {outputOpen && (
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
                  className="md-body max-h-80 overflow-auto px-4 py-3 text-fg-strong"
                >
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{activeCell.answerText}</ReactMarkdown>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </article>

    {answerExpanded && activeCell?.answerText && (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm dark:bg-black/75"
        onClick={() => setAnswerExpanded(false)}
      >
        <div
          className="flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-popover"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
            <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg-strong">
              <MessageSquareText size={14} className="shrink-0 text-accent" />
              <span className="truncate">{name}</span>
              {activeCell.contextLength && (
                <span className="shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] font-normal text-fg-muted">
                  {fmtContextLabel(activeCell.contextLength)}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={copyAnswer}
                className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-fg-faint hover:text-fg-strong"
              >
                {copied ? <Check size={12} className="text-emerald-600 dark:text-emerald-400" /> : <Copy size={12} />}
                {copied ? "已复制" : "复制"}
              </button>
              <button
                type="button"
                onClick={() => setAnswerExpanded(false)}
                className="rounded-lg p-1 text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong"
              >
                <X size={16} />
              </button>
            </div>
          </div>
          <div className="md-body min-h-0 flex-1 overflow-auto px-6 py-5 text-fg-strong">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{activeCell.answerText}</ReactMarkdown>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
