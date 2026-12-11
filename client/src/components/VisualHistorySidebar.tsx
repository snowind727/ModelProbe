import type { VisualRenderMode, VisualRunAttempt } from "@shared/types";
import { PanelLeftClose } from "lucide-react";
import { fmtMs } from "../lib/format";
import { VisualThumbnail } from "./VisualThumbnail";
import { VisualRetryBadge } from "./VisualRetryBadge";
import { groupVisualAttempts, type VisualAttemptGroup } from "@shared/visualHistory";

const STATUS_LABELS: Record<VisualRunAttempt["status"], string> = {
  pending: "等待", warming_up: "预热中", running: "生成中", completed: "完成", error: "失败", aborted: "已停止",
};

export function VisualHistorySidebar({ attempts, mode, selectedId, live, liveStatus = "running", disabled, onSelect, onCompareVersions, onHide }: {
  attempts: VisualRunAttempt[];
  mode: VisualRenderMode;
  selectedId: string | null;
  live: boolean;
  liveStatus?: VisualRunAttempt["status"];
  disabled: boolean;
  onSelect: (id: string | null) => void;
  onCompareVersions: (group: VisualAttemptGroup) => void;
  onHide: () => void;
}) {
  const groups = groupVisualAttempts(attempts);
  const latestId = attempts.at(-1)?.id;
  const activeId = selectedId ?? (!live ? latestId : undefined);
  const selectVersion = (id: string) => onSelect(id === latestId && !live ? null : id);
  return (
    <aside aria-label="运行结果时间线" className="flex w-44 max-w-[42%] shrink-0 flex-col border-r border-line bg-surface/60 sm:w-56">
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2 text-xs font-medium text-fg-strong">
        <span>运行记录 <span className="ml-1 font-normal tabular-nums text-fg-muted">{groups.length}</span></span>
        <button type="button" aria-label="隐藏运行记录" title="隐藏运行记录" aria-expanded="true"
          disabled={disabled} onClick={onHide}
          className="shrink-0 rounded-md p-1.5 text-fg-muted transition-colors hover:bg-panel hover:text-fg-strong disabled:opacity-40">
          <PanelLeftClose size={14} />
        </button>
      </div>
      <ol className="min-h-0 flex-1 space-y-2 overflow-auto p-2">
        {groups.map((group, index) => {
          const attempt = group.latest;
          const latest = attempt.id === latestId && !live;
          const selected = group.versions.some((version) => version.id === activeId);
          return (
            <li key={group.id} className={`rounded-lg border p-2.5 ${selected ? "border-accent/40 bg-accent/10" : "border-line bg-panel"}`}>
              <button
                type="button"
                aria-pressed={selected}
                disabled={disabled}
                onClick={() => selectVersion(attempt.id)}
                className="w-full rounded-md text-left text-xs transition-colors hover:text-fg-strong disabled:opacity-40"
              >
                <VisualThumbnail attempt={attempt} mode={mode} />
                <span className="flex items-center justify-between gap-1 font-medium text-fg-strong">
                  <span>第 {index + 1} 次{latest ? " · 最新" : ""}</span>
                  <span className={attempt.status === "error" ? "text-rose-500" : "text-fg-muted"}>{STATUS_LABELS[attempt.status]}</span>
                </span>
                <span className="mt-1.5 block text-[11px] tabular-nums text-fg-muted">
                  {attempt.startedAt ? new Date(attempt.startedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "历史结果"}
                </span>
                <span className="mt-1 block truncate text-[11px] text-fg-muted" title={attempt.modelName}>{attempt.modelName}</span>
                {attempt.metrics && <span className="mt-1 block text-[11px] text-fg-faint">耗时 {fmtMs(attempt.metrics.totalMs)}</span>}
              </button>
              <VisualRetryBadge versions={group.versions} selectedId={activeId} disabled={disabled}
                onView={selectVersion} onCompare={() => onCompareVersions(group)} />
            </li>
          );
        })}
        {live && (
          <li>
            <button type="button" aria-pressed={selectedId === null} disabled={disabled} onClick={() => onSelect(null)}
              className={`w-full rounded-lg border p-2.5 text-left text-xs ${selectedId === null ? "border-accent/40 bg-accent/10 text-accent-text" : "border-line bg-panel text-fg-muted"}`}>
              最新运行 · {STATUS_LABELS[liveStatus]}…
            </button>
          </li>
        )}
      </ol>
    </aside>
  );
}
