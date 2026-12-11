import type { VisualRunAttempt } from "@shared/types";
import { VISUAL_DIAGNOSTIC_LABELS, VISUAL_RETRY_REASONS } from "@shared/visualRetry";
import { Columns2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function VisualRetryBadge({ versions, selectedId, disabled, onView, onCompare }: {
  versions: VisualRunAttempt[];
  selectedId?: string;
  disabled: boolean;
  onView: (id: string) => void;
  onCompare?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    return () => { dialog?.close(); previous?.focus(); };
  }, [open]);
  const count = Math.max(versions.filter((version) => version.visualRetry).length, ...versions.map((version) => version.visualRetry?.steps.length ?? 0));
  if (!count) return null;
  return <>
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <button type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}
        className="rounded-md border border-accent/25 bg-accent/10 px-2 py-1 text-[11px] text-accent-text hover:bg-accent/20 disabled:opacity-40">
        已重试 {count} 次
      </button>
      {versions.length > 1 && onCompare && <button type="button" disabled={disabled} onClick={onCompare}
        className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-fg-muted hover:bg-panel hover:text-fg-strong disabled:opacity-40">
        <Columns2 size={11} />对比
      </button>}
    </div>
    {open && createPortal(<dialog ref={dialogRef} aria-labelledby={titleId} onClose={() => setOpen(false)}
      onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
      className="m-auto max-h-[80vh] w-[calc(100%_-_2rem)] max-w-md overflow-auto rounded-2xl border border-line bg-popover p-5 text-fg shadow-popover backdrop:bg-slate-900/45 backdrop:backdrop-blur-sm dark:backdrop:bg-black/65">
      <div className="flex items-center justify-between gap-3">
        <h4 id={titleId} className="text-sm font-semibold text-fg-strong">重试记录 · {count} 次</h4>
        <button type="button" aria-label="关闭重试记录" onClick={() => setOpen(false)} className="rounded-lg p-1 text-fg-muted hover:bg-surface"><X size={16} /></button>
      </div>
      <ol className="mt-4 space-y-3 text-xs">
        {versions.map((version, index) => {
          const step = version.visualRetry?.steps.at(-1);
          return <li key={version.id} className={`rounded-lg border bg-panel p-3 ${selectedId === version.id ? "border-accent/40" : "border-line"}`}>
            <div className="flex items-center justify-between gap-3">
              <p className="font-medium text-fg-strong">{step ? `第 ${index + (versions[0].visualRetry ? 1 : 0)} 次：${VISUAL_RETRY_REASONS[step.reason]}` : "初始版本"}</p>
              <button type="button" disabled={disabled} onClick={() => { setOpen(false); onView(version.id); }}
                className="shrink-0 rounded-md border border-line px-2 py-1 text-accent-text hover:bg-accent/10 disabled:opacity-40">查看版本</button>
            </div>
            {selectedId === version.id && <p className="mt-1 text-[11px] text-accent-text">正在查看</p>}
            {step?.details && <p className="mt-1 whitespace-pre-wrap break-words leading-5 text-fg-muted">{step.details}</p>}
            {!!step?.diagnostics?.length && <p className="mt-1 text-fg-muted">页面报错摘要 {step.diagnostics.map((item) => VISUAL_DIAGNOSTIC_LABELS[item]).join("、")}</p>}
            {!!step?.runtimeErrors?.length && <details className="mt-2 text-fg-muted"><summary className="cursor-pointer">页面报错</summary><ul className="mt-1 space-y-1 break-all font-mono">{step.runtimeErrors.map((error, i) => <li key={i}>{error}</li>)}</ul></details>}
          </li>;
        })}
      </ol>
    </dialog>, document.body)}
  </>;
}
