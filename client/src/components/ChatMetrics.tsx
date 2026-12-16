import type { SpeedMetrics } from "@shared/types";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { fmtMs, fmtSpeed } from "../lib/format";
import { MetricsGrid } from "./MetricsGrid";

interface Props {
  metrics?: SpeedMetrics;
  liveTtftMs?: number;
  live?: boolean;
  isLocal?: boolean;
  previous?: boolean;
}

export function ChatMetrics({ metrics, liveTtftMs, live, isLocal, previous }: Props) {
  const [open, setOpen] = useState(!previous);
  const first = metrics?.ttftMs ?? liveTtftMs;
  const title = previous ? "本轮指标" : "性能指标";
  return (
    <div className={previous ? "text-[11px]" : "shrink-0 border-b border-line/80 bg-surface/30 px-3.5 py-2 text-xs dark:bg-black/15"}>
      <button type="button" aria-expanded={open} aria-label={(open ? "收起" : "展开") + title}
        onClick={() => setOpen(value => !value)}
        className="flex w-full items-center gap-2 text-fg-muted transition-colors hover:text-fg-strong">
        <span className="shrink-0 font-medium">{title}</span>
        {!open && (first != null || metrics) && (
          <span className="min-w-0 truncate tabular-nums text-fg-muted">
            首字 {fmtMs(first)} · {fmtSpeed(metrics)} · 耗时 {fmtMs(metrics?.totalMs)}
          </span>
        )}
        <ChevronDown size={14} className={`ml-auto shrink-0 transition-transform ${open ? "" : "-rotate-90"}`} />
      </button>
      {open && (
        <div className="mp-chat-metrics mt-2">
          <MetricsGrid metrics={metrics} live={live} liveTtftMs={liveTtftMs} isLocal={isLocal} />
          {metrics && (
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-fg-muted">
              <span>输入 {metrics.promptTokens ?? "—"} tok</span>
              <span>思考 {fmtMs(metrics.thinkingMs)}</span>
              <span>解码 {fmtMs(metrics.decodeMs)}</span>
              <span>端到端 {metrics.e2eTokensPerSec.toFixed(1)} tok/s</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
