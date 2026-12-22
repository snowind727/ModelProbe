import type { SpeedMetrics } from "@shared/types";
import { Clock, Cpu, Gauge, Layers, MemoryStick, Zap } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

interface Props {
  metrics?: SpeedMetrics;
  liveTtftMs?: number | null;
  live?: boolean;
  isLocal?: boolean;
  compact?: boolean;
  hotTtft?: boolean;
  hotDecode?: boolean;
  hotPrefill?: boolean;
  hotTotal?: boolean;
  hotMemory?: boolean;
}

function splitMs(ms?: number | null): { num: string; unit: string } {
  if (ms == null || !Number.isFinite(ms)) return { num: "—", unit: "" };
  if (ms < 1000) return { num: `${Math.round(ms)}`, unit: "ms" };
  return { num: (ms / 1000).toFixed(2), unit: "s" };
}

function splitSpeed(value?: number | null, estimated?: boolean, decimals = 1): { num: string; unit: string } {
  if (value == null || !Number.isFinite(value)) return { num: "—", unit: "" };
  return {
    num: `${estimated ? "~" : ""}${value.toFixed(decimals)}`,
    unit: "tok/s",
  };
}

function splitMemory(mb?: number | null, delta = false): {
  num: string;
  unit: string;
} {
  if (mb == null || !Number.isFinite(mb)) {
    return { num: "—", unit: "" };
  }
  const safe = Math.max(0, mb);
  if (safe >= 1024) {
    return { num: `${delta ? "+" : ""}${(safe / 1024).toFixed(2)}`, unit: "GB" };
  }
  const rounded = Math.round(safe);
  return { num: `${delta && rounded > 0 ? "+" : ""}${rounded}`, unit: "MB" };
}

export function MetricsGrid({
  metrics,
  liveTtftMs,
  live,
  isLocal,
  compact,
  hotTtft,
  hotDecode,
  hotPrefill,
  hotTotal,
  hotMemory,
}: Props) {
  const estimated = metrics?.tokenCountSource === "estimated";
  const ttft = splitMs(metrics?.ttftMs ?? liveTtftMs);
  const decodeValue =
    metrics && (!live || (metrics.completionTokens > 0 && (metrics.ttftMs == null || metrics.decodeMs >= 100)))
      ? metrics.decodeTokensPerSec
      : null;
  const decode = splitSpeed(decodeValue, estimated, 1);
  const prefill = splitSpeed(live ? null : metrics?.prefillTokensPerSec, estimated, 0);
  const total = splitMs(metrics?.totalMs);

  return (
    <div className="mp-metrics">
      <div className={`mp-metrics-grid grid gap-2.5 ${compact ? "mp-metrics-compact" : ""}`}>
        <KpiTile
          icon={<Zap size={12} />}
          label="首字延迟"
          num={ttft.num}
          unit={ttft.unit}
          hot={hotTtft}
        />
        <KpiTile
          icon={<Gauge size={12} />}
          label="Token 输出速度"
          num={decode.num}
          unit={decode.unit}
          hot={hotDecode}
          primary
        />
        <KpiTile
          icon={<Cpu size={12} />}
          label="预填充速度"
          num={prefill.num}
          unit={prefill.unit}
          hot={hotPrefill}
        />
        <KpiTile
          icon={<Clock size={12} />}
          label="耗时"
          num={total.num}
          unit={total.unit}
          hot={hotTotal}
        />
        <TokenTile metrics={metrics} live={live} />
        <MemoryTile metrics={metrics} isLocal={isLocal} hot={hotMemory} />
      </div>
    </div>
  );
}

function KpiTile({
  icon,
  label,
  num,
  unit,
  sub,
  hot,
  primary,
  title,
}: {
  icon: ReactNode;
  label: string;
  num: string;
  unit: string;
  sub?: string;
  hot?: boolean;
  primary?: boolean;
  title?: string;
}) {
  return (
    <div
      title={title}
      className={`flex min-w-0 flex-col rounded-xl border px-3 py-2.5 transition-colors ${
        hot
          ? "border-emerald-400/45 bg-emerald-500/[0.07] dark:border-emerald-400/35 dark:bg-emerald-400/[0.08]"
          : primary
            ? "border-accent/30 bg-accent/[0.05] dark:border-accent/25 dark:bg-accent/[0.06]"
            : "border-line/80 bg-surface/65 dark:border-white/[0.07] dark:bg-white/[0.025]"
      }`}
    >
      <div className="flex min-h-5 min-w-0 items-center justify-between gap-1.5">
        <span title={label} className="inline-flex min-h-5 min-w-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-fg-muted">
          <span className={`shrink-0 ${hot ? "text-emerald-500 dark:text-emerald-300" : primary ? "text-accent" : "text-fg-faint"}`}>
            {icon}
          </span>
          <span className="truncate">{label}</span>
        </span>
        {sub && (
          <span className="shrink-0 whitespace-nowrap rounded bg-panel/80 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-fg-muted dark:bg-white/[0.06]">
            {sub}
          </span>
        )}
      </div>
      <MetricValue valueKey={`${num} ${unit}`}>
        <span
          className={
            hot
              ? "text-emerald-600 dark:text-emerald-300"
              : primary && num !== "—"
                ? "text-accent-text dark:text-cyan-200"
                : "text-fg-strong"
          }
        >
          {num}
        </span>
        {unit && <span className="text-[11px] font-normal text-fg-muted">{unit}</span>}
      </MetricValue>
    </div>
  );
}

function TokenTile({ metrics, live }: { metrics?: SpeedMetrics; live?: boolean }) {
  const prefix = metrics?.tokenCountSource === "estimated" ? "~" : "";
  const showTokens = !!metrics && (!live || metrics.completionTokens > 0);
  return (
    <div className="flex min-w-0 flex-col rounded-xl border border-line/80 bg-surface/65 px-3 py-2.5 dark:border-white/[0.07] dark:bg-white/[0.025]">
      <span title="Token 输出｜思考" className="inline-flex min-h-5 min-w-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-fg-muted">
        <span className="shrink-0 text-fg-faint">
          <Layers size={12} />
        </span>
        <span className="truncate">Token 输出｜思考</span>
      </span>
      {showTokens ? (
        <MetricValue valueKey={`${prefix}${metrics.answerTokens}｜${metrics.thinkingTokens}`}>
          <span>
            {prefix}
            {metrics.answerTokens}
          </span>
          <span className="text-sm font-normal text-fg-faint">｜</span>
          <span>{metrics.thinkingTokens}</span>
        </MetricValue>
      ) : (
        <MetricValue valueKey="—">—</MetricValue>
      )}
    </div>
  );
}

function MemoryTile({ metrics, isLocal, hot }: { metrics?: SpeedMetrics; isLocal?: boolean; hot?: boolean }) {
  const memoryPeak = isLocal ? splitMemory(metrics?.processMemoryMb) : { num: "—", unit: "" };
  const memoryDelta = isLocal ? splitMemory(metrics?.processMemoryDeltaMb, true) : { num: "—", unit: "" };
  const memoryBaseline = isLocal ? splitMemory(metrics?.processMemoryBaselineMb) : { num: "—", unit: "" };
  const showMemory = !!isLocal && (memoryDelta.num !== "—" || memoryBaseline.num !== "—");
  const deltaText = memoryDelta.unit ? `${memoryDelta.num} ${memoryDelta.unit}` : memoryDelta.num;
  const baselineText = memoryBaseline.unit ? `${memoryBaseline.num} ${memoryBaseline.unit}` : memoryBaseline.num;
  const peakText = memoryPeak.unit ? `${memoryPeak.num} ${memoryPeak.unit}` : memoryPeak.num;
  const tooltip = isLocal
    ? `内存增量 = 请求期间的采样峰值 − 原始内存（请求前基线）。开启预热可先加载模型，排除模型加载的增长。已存在的 KV 缓存和内存池计入基线，复用它们不产生新的内存增量。共享服务的其他请求也可能影响结果。原始内存：${baselineText}，进程峰值：${peakText}。${metrics?.processMemorySource === "rss" ? "当前使用 RSS，可能无法完整反映 Metal/MLX 分配。" : !metrics?.processMemorySource ? "旧记录使用旧采样方式，需重新评测以获得字节级采样结果。" : "macOS 使用字节级物理内存采样。"}`
    : "云端模型不采集本机进程内存。";

  return (
    <div
      title={tooltip}
      className={`flex min-w-0 flex-col rounded-xl border px-3 py-2.5 transition-colors ${
        hot
          ? "border-emerald-400/45 bg-emerald-500/[0.07] dark:border-emerald-400/35 dark:bg-emerald-400/[0.08]"
          : "border-line/80 bg-surface/65 dark:border-white/[0.07] dark:bg-white/[0.025]"
      }`}
    >
      <div className="flex min-h-5 min-w-0 items-center justify-between gap-1.5">
        <span title="内存增量｜原始" className="inline-flex min-h-5 min-w-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-fg-muted">
          <span className={`shrink-0 ${hot ? "text-emerald-500 dark:text-emerald-300" : "text-fg-faint"}`}>
            <MemoryStick size={12} />
          </span>
          <span className="truncate">内存增量｜原始</span>
        </span>
        {isLocal && metrics?.processMemorySource === "rss" && (
          <span className="shrink-0 whitespace-nowrap rounded bg-panel/80 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-fg-muted dark:bg-white/[0.06]">
            RSS
          </span>
        )}
      </div>
      {showMemory ? (
        <MetricValue valueKey={`${deltaText}｜${baselineText}`}>
          <span className="inline-flex items-baseline gap-0.5">
            <span className={hot ? "text-emerald-600 dark:text-emerald-300" : undefined}>{memoryDelta.num}</span>
            {memoryDelta.unit && <span className="text-[0.6em] font-normal text-fg-muted">{memoryDelta.unit}</span>}
          </span>
          <span className="text-[0.74em] font-normal text-fg-faint">｜</span>
          <span className="inline-flex items-baseline gap-0.5">
            <span>{memoryBaseline.num}</span>
            {memoryBaseline.unit && <span className="text-[0.6em] font-normal text-fg-muted">{memoryBaseline.unit}</span>}
          </span>
        </MetricValue>
      ) : (
        <MetricValue valueKey="—">—</MetricValue>
      )}
    </div>
  );
}

function MetricValue({ children, valueKey }: { children: ReactNode; valueKey: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef<HTMLDivElement>(null);

  const fit = useCallback(() => {
    const container = containerRef.current;
    const value = valueRef.current;
    if (!container || !value || !container.clientWidth) return;
    let size = 19;
    value.style.fontSize = `${size}px`;
    while (value.getBoundingClientRect().width > container.clientWidth && size > 10) {
      size -= 0.5;
      value.style.fontSize = `${size}px`;
    }
  }, []);

  useLayoutEffect(() => {
    fit();
  }, [valueKey, fit]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    void document.fonts.ready.then(() => {
      if (!disposed) fit();
    });
    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [fit]);

  return (
    <div ref={containerRef} title={valueKey} className="mt-2 flex h-6 min-w-0 items-center overflow-hidden">
      <div ref={valueRef} className="inline-flex shrink-0 items-baseline gap-1 whitespace-nowrap font-mono text-[19px] font-semibold leading-none tracking-tight tabular-nums text-fg-strong">
        {children}
      </div>
    </div>
  );
}
