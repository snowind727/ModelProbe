import { DEFAULT_OMLX_THINKING_MAX_TOKENS } from "@shared/constants";
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

const PRESET_RATIOS: readonly (number | undefined)[] = [undefined, 0.2, 0.3, 0.5, 0.7, 0.8];

function formatRatio(ratio: number | undefined): string {
  if (ratio == null) return "不限";
  return `${Math.round(ratio * 100)}%`;
}

interface Props {
  value: number | undefined;
  disabled?: boolean;
  usesDefaultMaxTokens?: boolean;
  onChange: (ratio: number | undefined) => void;
}

export function ThinkingBudgetSelect({ value, disabled = false, usesDefaultMaxTokens = false, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const expanded = open && !disabled;

  useEffect(() => {
    if (!expanded) return;
    const activeIndex = PRESET_RATIOS.findIndex((item) => item === value);
    optionRefs.current[activeIndex >= 0 ? activeIndex : 0]?.focus();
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

  function commitCustom() {
    const parsed = Number(customDraft.trim());
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 99) return;
    onChange(Math.round(parsed) / 100);
    setCustomDraft("");
    closeAndFocus();
  }

  return (
    <div
      ref={rootRef}
      className="relative inline-flex flex-wrap items-center gap-x-2.5 gap-y-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <span id={`${id}-label`} className="text-xs text-fg-muted">思考上限</span>
      <button
        ref={triggerRef}
        id={`${id}-trigger`}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={expanded}
        aria-controls={expanded ? `${id}-options` : undefined}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-describedby={usesDefaultMaxTokens ? `${id}-hint` : undefined}
        disabled={disabled}
        title={
          usesDefaultMaxTokens
            ? `仅对 oMLX (/v1/chat/completions) 生效：未配置 maxTokens，默认按 ${DEFAULT_OMLX_THINKING_MAX_TOKENS} 换算为顶层 thinking_budget`
            : "仅对 oMLX (/v1/chat/completions) 生效：按 maxTokens × 占比换算为顶层 thinking_budget"
        }
        onClick={() => setOpen((previous) => !previous)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={`inline-flex min-w-[84px] items-center justify-between gap-3 rounded-lg border bg-panel px-3 py-1.5 text-xs font-medium text-fg-strong shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-ink/80 dark:shadow-none ${
          expanded
            ? "border-accent/50 ring-2 ring-accent/10 dark:border-accent/50"
            : "border-line hover:border-fg-faint dark:border-white/[0.08] dark:hover:border-white/20"
        }`}
      >
        <span id={`${id}-value`} className="tabular-nums">{formatRatio(value)}</span>
        <ChevronDown size={13} aria-hidden="true" className={`text-fg-muted transition-transform ${expanded ? "rotate-180" : ""}`} />
      </button>
      {usesDefaultMaxTokens && (
        <span id={`${id}-hint`} className="text-[11px] text-fg-muted">
          未设输出上限时，默认按 {DEFAULT_OMLX_THINKING_MAX_TOKENS} tokens 计算思考预算
        </span>
      )}
      {expanded && (
        <div
          id={`${id}-options`}
          role="listbox"
          aria-labelledby={`${id}-label`}
          className={`absolute left-0 top-full z-30 mt-2 w-52 rounded-xl border border-line bg-popover p-1.5 shadow-popover ${usesDefaultMaxTokens ? "" : "sm:left-auto sm:right-0"}`}
          onKeyDown={(event) => {
            if ((event.target as HTMLElement)?.tagName === "INPUT") {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeAndFocus();
              }
              return;
            }
            const index = optionRefs.current.indexOf(document.activeElement as HTMLButtonElement);
            let nextIndex: number;
            switch (event.key) {
              case "ArrowDown": nextIndex = (index + 1) % PRESET_RATIOS.length; break;
              case "ArrowUp": nextIndex = (index + PRESET_RATIOS.length - 1) % PRESET_RATIOS.length; break;
              case "Home": nextIndex = 0; break;
              case "End": nextIndex = PRESET_RATIOS.length - 1; break;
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
          {PRESET_RATIOS.map((ratio, index) => {
            const selected = value === ratio;
            return (
              <button
                key={ratio ?? "unlimited"}
                ref={(element) => { optionRefs.current[index] = element; }}
                type="button"
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                onClick={() => { onChange(ratio); closeAndFocus(); }}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 ${
                  selected
                    ? "bg-accent/10 font-medium text-accent-text dark:bg-white/[0.08] dark:text-white"
                    : "text-fg hover:bg-surface focus:bg-surface dark:hover:bg-white/[0.05] dark:focus:bg-white/[0.05]"
                }`}
              >
                <span>{formatRatio(ratio)}</span>
                {selected && <Check size={13} aria-hidden="true" className="text-accent" />}
              </button>
            );
          })}
          <div className="my-1.5 border-t border-line/80 dark:border-white/[0.06]" />
          <div className="flex items-center gap-1.5 px-1">
            <input
              type="number"
              min={1}
              max={99}
              step={1}
              value={customDraft}
              onChange={(event) => setCustomDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitCustom();
                }
              }}
              placeholder="自定义 1–99"
              className="w-full rounded-md border border-line bg-surface px-2 py-1 text-xs tabular-nums text-fg-strong outline-none focus:border-accent/60 dark:border-white/[0.08] dark:bg-ink/80"
            />
            <span className="shrink-0 text-[11px] text-fg-muted">%</span>
            <button
              type="button"
              onClick={commitCustom}
              className="shrink-0 rounded-md border border-line px-2 py-1 text-[11px] font-medium text-fg-strong transition-colors hover:bg-surface dark:border-white/[0.08]"
            >
              确定
            </button>
          </div>
          <p className="mt-1.5 px-1.5 text-[10px] leading-relaxed text-fg-faint">
            仅对 oMLX 生效，按 maxTokens{usesDefaultMaxTokens ? `（默认 ${DEFAULT_OMLX_THINKING_MAX_TOKENS}）` : ""} 换算为顶层 thinking_budget。
          </p>
        </div>
      )}
    </div>
  );
}
