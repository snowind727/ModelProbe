import type { VisualRenderMode, VisualRunAttempt } from "@shared/types";
import { X } from "lucide-react";
import { extractVisualCode } from "../lib/format";
import { selectedVisualVersions, visualVersionLabels } from "../lib/visualVersions";
import { ScaledVisualStage, type PreviewViewport } from "./ScaledVisualStage";

export function VisualVersionComparison({ mode, versions, selectedIds, viewport, onSelectionChange }: {
  mode: VisualRenderMode;
  versions: VisualRunAttempt[];
  selectedIds: string[];
  viewport: PreviewViewport;
  onSelectionChange: (ids: string[]) => void;
}) {
  const labels = visualVersionLabels(versions);
  const selected = selectedVisualVersions(versions, selectedIds);
  return <div aria-label="重试版本对比" className="flex min-h-0 flex-1 flex-col bg-surface/40">
    {!selected.length && <div role="status" className="flex flex-1 items-center justify-center p-6 text-sm text-fg-muted">请在顶部选择要对比的版本。</div>}
    {!!selected.length && <div className={`grid min-h-0 flex-1 auto-rows-fr grid-cols-1 gap-2 overflow-hidden p-2 ${selected.length > 1 ? "md:grid-cols-2" : ""}`}>
      {selected.map((version) => {
        const code = version.stages?.length ? [...version.stages].reverse().find((stage) => stage.code)?.code : extractVisualCode(version.answerText, mode);
        return <section key={version.id} aria-label={labels.get(version.id)} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel">
          <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-line px-2 text-[11px]">
            <span className="min-w-0 truncate font-medium text-fg-strong">{labels.get(version.id)}{version.id === versions.at(-1)?.id ? " · 最新" : ""}</span>
            <button type="button" aria-label={`移除${labels.get(version.id)}`} title="移除此版本" onClick={() => onSelectionChange(selected.filter((item) => item.id !== version.id).map((item) => item.id))} className="shrink-0 rounded p-0.5 text-fg-muted hover:bg-surface hover:text-fg-strong"><X size={12} /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            {code ? <ScaledVisualStage mode={mode} code={code} viewport={viewport} />
              : <div className="flex h-full items-center justify-center p-4 text-sm text-fg-muted">{version.errorMessage || "该版本没有可预览的画面"}</div>}
          </div>
        </section>;
      })}
    </div>}
  </div>;
}
