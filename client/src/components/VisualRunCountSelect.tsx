import type { RunRepeatCount } from "@shared/types";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

const COUNTS: readonly RunRepeatCount[] = [1, 2, 3, 4, 5];

interface Props {
  value: RunRepeatCount;
  disabled?: boolean;
  onChange: (count: RunRepeatCount) => void;
}

export function VisualRunCountSelect({ value, disabled = false, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const expanded = open && !disabled;

  useEffect(() => {
    if (!expanded) return;
    optionRefs.current[value - 1]?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [expanded, value]);

  function closeAndFocus() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <div
      ref={rootRef}
      className="relative inline-flex items-center gap-2.5"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <span id={`${id}-label`} className="text-xs text-fg-muted">运行次数</span>
      <button
        ref={triggerRef}
        id={`${id}-trigger`}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? `${id}-options` : undefined}
        aria-labelledby={`${id}-label ${id}-value`}
        disabled={disabled}
        onClick={() => setOpen((previous) => !previous)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={`inline-flex min-w-[84px] items-center justify-between gap-3 rounded-lg border bg-panel px-3 py-1.5 text-xs font-medium text-fg-strong shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-ink/80 dark:shadow-none ${expanded
          ? "border-accent/50 ring-2 ring-accent/10 dark:border-accent/50"
          : "border-line hover:border-fg-faint dark:border-white/[0.08] dark:hover:border-white/20"}`}
      >
        <span id={`${id}-value`} className="tabular-nums">{value} 次</span>
        <ChevronDown size={13} aria-hidden="true" className={`text-fg-muted transition-transform ${expanded ? "rotate-180" : ""}`} />
      </button>
      {expanded && (
        <div
          id={`${id}-options`}
          role="listbox"
          aria-labelledby={`${id}-label`}
          className="absolute right-0 top-full z-30 mt-2 w-32 rounded-xl border border-line bg-popover p-1 shadow-popover"
          onKeyDown={(event) => {
            const index = optionRefs.current.indexOf(document.activeElement as HTMLButtonElement);
            let nextIndex: number;
            switch (event.key) {
              case "ArrowDown": nextIndex = (index + 1) % COUNTS.length; break;
              case "ArrowUp": nextIndex = (index + COUNTS.length - 1) % COUNTS.length; break;
              case "Home": nextIndex = 0; break;
              case "End": nextIndex = COUNTS.length - 1; break;
              case "Escape":
                event.preventDefault();
                event.stopPropagation();
                closeAndFocus();
                return;
              default: return;
            }
            event.preventDefault();
            optionRefs.current[nextIndex]?.focus();
          }}
        >
          {COUNTS.map((count, index) => (
            <button
              key={count}
              ref={(element) => { optionRefs.current[index] = element; }}
              type="button"
              role="option"
              aria-selected={value === count}
              tabIndex={-1}
              onClick={() => { onChange(count); closeAndFocus(); }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 ${value === count
                ? "bg-accent/10 font-medium text-accent-text dark:bg-white/[0.08] dark:text-white"
                : "text-fg hover:bg-surface focus:bg-surface dark:hover:bg-white/[0.05] dark:focus:bg-white/[0.05]"}`}
            >
              <span>{count} 次</span>
              {value === count && <Check size={13} aria-hidden="true" className="text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
