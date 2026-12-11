import type { ModelConfigView, VisualRetryDestination, VisualRetryReason, VisualRetryRequest, VisualRunAttempt, VisualRuntimeDiagnostic } from "@shared/types";
import { isSameVisualRetryProvider, VISUAL_DIAGNOSTIC_LABELS, VISUAL_RETRY_REASONS } from "@shared/visualRetry";
import { RotateCcw, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

function displayEndpoint(baseUrl: string): string | undefined {
  try {
    const url = new URL(baseUrl);
    if (url.protocol === "http:" || url.protocol === "https:") return url.origin;
  } catch {
    return undefined;
  }
}

export function VisualRetryDialog({ attempt, stageIndex, diagnostics, destination, provider, disabled, onRetry, onClose }: {
  attempt: VisualRunAttempt;
  stageIndex?: number;
  diagnostics: VisualRuntimeDiagnostic[];
  destination: VisualRetryDestination;
  provider: Pick<ModelConfigView, "name" | "baseUrl" | "isLocal">;
  disabled: boolean;
  onRetry: (request: VisualRetryRequest) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const reasonName = useId();
  const detailsId = useId();
  const [reason, setReason] = useState<VisualRetryReason | null>(null);
  const [details, setDetails] = useState("");
  const [allowDestinationChange, setAllowDestinationChange] = useState(false);
  const needsConfirmation = !isSameVisualRetryProvider(attempt.visualDestination, destination);
  const canSubmit = !!reason && !disabled && (!needsConfirmation || allowDestinationChange);
  const endpoint = displayEndpoint(provider.baseUrl);
  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    return () => { dialog?.close(); previous?.focus(); };
  }, []);
  return createPortal(
    <dialog ref={dialogRef} aria-labelledby={titleId} onClose={onClose}
      onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
      className="m-auto w-[calc(100%_-_2rem)] max-w-md rounded-2xl border border-line bg-popover p-5 text-fg shadow-popover backdrop:bg-slate-900/45 backdrop:backdrop-blur-sm dark:backdrop:bg-black/65">
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!reason || !canSubmit) return;
        onRetry({
          sourceAttemptId: attempt.id,
          reason,
          details: details.trim() || undefined,
          diagnostics: diagnostics.length ? diagnostics : undefined,
          stageIndex,
          destination,
          allowDestinationChange: needsConfirmation && allowDestinationChange,
        });
        onClose();
      }}>
        <div className="flex items-center justify-between gap-3">
          <h4 id={titleId} className="text-sm font-semibold text-fg-strong">基于当前结果重试</h4>
          <button type="button" aria-label="关闭重试弹窗" onClick={onClose} className="rounded-lg p-1 text-fg-muted hover:bg-surface"><X size={16} /></button>
        </div>
        <div className="mt-3 space-y-1 rounded-lg border border-line bg-surface/50 p-3 text-xs">
          <p className="break-all font-medium text-fg-strong">接收方 {provider.name} · {destination.modelId}（{provider.isLocal ? "本地" : "云端"}）</p>
          {endpoint && <p className="break-all font-mono text-fg-muted">{endpoint}</p>}
          <p className="leading-5 text-fg-muted">将发送原始提示词、所选结果、报错摘要和本次补充说明。</p>
          {needsConfirmation && (
            <label className="flex items-start gap-2 pt-1 text-amber-700 dark:text-amber-300">
              <input type="checkbox" className="mt-0.5" required checked={allowDestinationChange}
                onChange={(event) => setAllowDestinationChange(event.target.checked)} />
              <span>{attempt.visualDestination
                ? "接收方与该版本原来的供应商或接口不同。我确认将历史内容发给上方接收方。"
                : "无法确认该历史版本原来的供应商。我确认将历史内容发给上方接收方。"}</span>
            </label>
          )}
        </div>
        <fieldset className="mt-4 space-y-2">
          <legend className="mb-2 text-xs font-medium text-fg-strong">重试原因</legend>
          {(Object.entries(VISUAL_RETRY_REASONS) as [VisualRetryReason, string][]).map(([value, label]) => (
            <label key={value} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-sm ${reason === value ? "border-accent/50 bg-accent/10 text-accent-text" : "border-line"}`}>
              <input type="radio" name={reasonName} value={value} checked={reason === value} onChange={() => setReason(value)} required />
              {label}
            </label>
          ))}
        </fieldset>
        <label htmlFor={detailsId} className="mb-2 mt-4 block text-xs font-medium text-fg-strong">补充说明（可选）</label>
        <textarea id={detailsId} value={details} onChange={(event) => setDetails(event.target.value)} maxLength={4000} rows={3}
          placeholder="例如：关灯后太黑，希望能看清家具。请勿填写密钥。"
          className="w-full resize-y rounded-lg border border-line bg-panel px-3 py-2 text-sm text-fg-strong" />
        {diagnostics.length > 0 && <details className="mt-2 text-xs text-fg-muted">
          <summary className="cursor-pointer">页面报错摘要</summary>
          <ul className="mt-2 space-y-1">{diagnostics.map((item) => <li key={item}>{VISUAL_DIAGNOSTIC_LABELS[item]}</li>)}</ul>
        </details>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-line px-3 py-2 text-xs hover:bg-surface">取消</button>
          <button type="submit" disabled={!canSubmit} className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-40"><RotateCcw size={12} />开始重试</button>
        </div>
      </form>
    </dialog>, document.body,
  );
}
