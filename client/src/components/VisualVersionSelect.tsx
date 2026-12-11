import type { VisualRunAttempt } from "@shared/types";
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { selectedVisualVersions, visualVersionLabels } from "../lib/visualVersions";

export function VisualVersionSelect({ versions, selectedIds, onSelectionChange }: {
  versions: VisualRunAttempt[];
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 384, maxHeight: 320 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const selected = selectedVisualVersions(versions, selectedIds);
  const labels = visualVersionLabels(versions);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(384, window.innerWidth - 24);
      const top = rect.bottom + 8;
      setPosition({ left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)), top, width, maxHeight: Math.min(320, window.innerHeight - top - 12) });
    };
    place();
    const observer = new ResizeObserver(place);
    if (triggerRef.current) observer.observe(triggerRef.current);
    const dialog = triggerRef.current?.closest('[aria-modal="true"]');
    if (dialog) observer.observe(dialog);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open, selected.length]);

  useEffect(() => {
    if (!open) return;
    const focus = requestAnimationFrame(() => (popupRef.current?.querySelector<HTMLInputElement>("input:checked") ?? popupRef.current?.querySelector<HTMLInputElement>("input:not(:disabled)"))?.focus());
    const dismiss = (event: PointerEvent) => {
      if (!popupRef.current?.contains(event.target as Node) && !triggerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => { cancelAnimationFrame(focus); document.removeEventListener("pointerdown", dismiss); };
  }, [open]);

  const closeAndFocus = () => { setOpen(false); triggerRef.current?.focus(); };
  const toggleVersion = (versionId: string) => {
    if (selected.some((version) => version.id === versionId)) onSelectionChange(selected.filter((version) => version.id !== versionId).map((version) => version.id));
    else if (selected.length < 4) onSelectionChange([...selected.map((version) => version.id), versionId]);
  };
  return <>
    <button ref={triggerRef} type="button" aria-label="选择对比版本" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen((value) => !value)} onKeyDown={(event) => {
        if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); }
        if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); closeAndFocus(); }
      }}
      className="inline-flex items-center gap-2 rounded-lg border border-line bg-panel px-2.5 py-1 text-xs font-normal text-fg-strong hover:border-fg-faint">
      选择版本 <span className="tabular-nums text-fg-muted">{selected.length}/4</span><ChevronDown size={12} />
    </button>
    {open && createPortal(<div ref={popupRef} id={id} role="dialog" aria-label="对比版本选择" style={position}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeAndFocus(); } }}
      onBlur={(event) => {
        if (!popupRef.current?.contains(event.relatedTarget as Node) && !triggerRef.current?.contains(event.relatedTarget as Node)) setOpen(false);
      }}
      className="fixed z-[80] flex flex-col overflow-hidden rounded-xl border border-line bg-popover text-fg shadow-popover">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-3 py-2 text-xs">
        <span className="text-fg-muted">选择 2～4 个版本 · 已选 {selected.length}/4</span>
        <button type="button" onClick={closeAndFocus} className="rounded-md px-2 py-1 text-accent-text hover:bg-accent/10">完成</button>
      </div>
      <div className="min-h-0 space-y-1 overflow-auto p-1.5">
        {versions.map((version) => {
          const checked = selected.some((item) => item.id === version.id);
          return <label key={version.id} className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs ${checked ? "bg-accent/10 text-accent-text" : "text-fg-muted hover:bg-surface"}`}>
            <input type="checkbox" checked={checked} disabled={!checked && selected.length >= 4} onChange={() => toggleVersion(version.id)} />
            {labels.get(version.id)}{version.id === versions.at(-1)?.id ? " · 最新" : ""}
          </label>;
        })}
      </div>
    </div>, document.body)}
  </>;
}
