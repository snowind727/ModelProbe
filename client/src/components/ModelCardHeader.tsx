import type { CaseModelRunResult, InferenceEngine, ModelConfigView, ReasoningLevel, RunRepeatCount } from "@shared/types";
import { Play, Plus, RotateCcw, Square, Trash2, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { EngineTag } from "./EngineTag";

export interface CardRerunSelection {
  providerId: string;
  modelId: string;
  effort: string;
  repeatCount?: RunRepeatCount;
}

export interface CardRerunConfig {
  current: CardRerunSelection;
  providers: ModelConfigView[];
  occupiedKeys: string[];
  repeatable?: boolean;
  addWithoutRun?: boolean;
}

interface Props {
  cell: Pick<CaseModelRunResult, "modelName" | "status"> & { attempt?: number; repeatCount?: number };
  engine?: InferenceEngine;
  statusLabel?: string;
  liveColor?: string;
  runLabel?: "运行" | "重试" | "再跑几次";
  rerunConfig?: CardRerunConfig;
  onRun?: (selection?: CardRerunSelection) => void;
  onStop?: () => void;
  runDisabled?: boolean;
  onAdd?: (selection: CardRerunSelection) => void;
  onRemove?: () => void;
  addDisabled?: boolean;
  dragHandle?: ReactNode;
}

function modelOptionValue(providerId: string, modelId: string): string {
  return `${providerId}\0${modelId}`;
}

function targetKey(providerId: string, modelId: string, effort: string): string {
  return `${providerId}::${modelId}${effort ? `::${effort}` : ""}`;
}

const STATUS_TEXT: Record<CaseModelRunResult["status"], string> = {
  pending: "等待",
  warming_up: "预热中",
  running: "生成中",
  completed: "完成",
  error: "失败",
  aborted: "已停止",
};

function ModelName({ name }: { name: string }) {
  const containerRef = useRef<HTMLHeadingElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const text = textRef.current;
    if (!container || !text) return;
    let disposed = false;

    const fit = () => {
      if (disposed || !container.clientWidth) return;
      text.style.fontSize = "14px";
      const naturalWidth = text.getBoundingClientRect().width;
      const size = naturalWidth > container.clientWidth
        ? Math.max(10, Math.floor(14 * container.clientWidth / naturalWidth * 100) / 100)
        : 14;
      text.style.fontSize = `${size}px`;
    };

    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    void document.fonts.ready.then(fit);
    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [name]);

  return (
    <h3 ref={containerRef} className="min-w-0 truncate text-sm font-semibold leading-5 text-fg-strong" title={name}>
      <span ref={textRef}>{name}</span>
    </h3>
  );
}

export function ModelCardHeader({ cell, engine, statusLabel, liveColor, runLabel, rerunConfig, onRun, onStop, runDisabled, onAdd, onRemove, addDisabled, dragHandle }: Props) {
  const live = cell.status === "running" || cell.status === "warming_up";
  const actionLabel = runLabel ?? (cell.status === "pending" ? "运行" : cell.status === "error" ? "重试" : "再跑几次");
  const canConfigureRerun = actionLabel !== "运行" && !!rerunConfig;
  const [dialogMode, setDialogMode] = useState<"rerun" | "add" | null>(null);
  const dialogOpen = dialogMode !== null;
  const adding = dialogMode === "add";
  const dialogDisabled = adding ? addDisabled : runDisabled || live;
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedModelId, setSelectedModelId] = useState("");
  const [selectedEffort, setSelectedEffort] = useState("");
  const [selectedRepeatCount, setSelectedRepeatCount] = useState<RunRepeatCount>(1);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const runButtonRef = useRef<HTMLButtonElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const dialogTitleId = useId();
  const modelSelectId = useId();
  const effortSelectId = useId();
  const repeatSelectId = useId();

  useEffect(() => {
    if (!dialogOpen) return;
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      (adding ? addButtonRef : runButtonRef).current?.focus();
    };
  }, [dialogOpen, adding]);

  const providerGroups = useMemo(
    () => (rerunConfig?.providers ?? []).filter((provider) => (provider.models?.length ?? 0) > 0),
    [rerunConfig?.providers],
  );

  const selectedModel = useMemo(
    () =>
      rerunConfig?.providers
        .find((provider) => provider.id === selectedProviderId)
        ?.models?.find((item) => item.id === selectedModelId),
    [rerunConfig?.providers, selectedProviderId, selectedModelId],
  );

  const levels = useMemo<ReasoningLevel[]>(() => {
    if (!rerunConfig) return [];
    if (selectedModel?.reasoningEnabled === false) return [];
    const list = [...(selectedModel?.reasoningEfforts ?? [])];
    const isCurrentModel =
      selectedProviderId === rerunConfig.current.providerId && selectedModelId === rerunConfig.current.modelId;
    if (isCurrentModel && rerunConfig.current.effort && !list.some((item) => item.level === rerunConfig.current.effort)) {
      list.push({ level: rerunConfig.current.effort, apiValue: rerunConfig.current.effort });
    }
    return list;
  }, [rerunConfig, selectedModel, selectedProviderId, selectedModelId]);

  const hasCurrentInGroups = useMemo(
    () =>
      !!rerunConfig &&
      providerGroups.some(
        (provider) =>
          provider.id === rerunConfig.current.providerId &&
          provider.models?.some((item) => item.id === rerunConfig.current.modelId),
      ),
    [providerGroups, rerunConfig],
  );

  const isDuplicate = useMemo(() => {
    if (adding || !rerunConfig || !selectedProviderId || !selectedModelId) return false;
    return rerunConfig.occupiedKeys.includes(targetKey(selectedProviderId, selectedModelId, selectedEffort));
  }, [adding, rerunConfig, selectedProviderId, selectedModelId, selectedEffort]);

  function openDialog(mode: "rerun" | "add") {
    if (!rerunConfig) return;
    setSelectedProviderId(rerunConfig.current.providerId);
    setSelectedModelId(rerunConfig.current.modelId);
    setSelectedEffort(rerunConfig.current.effort);
    setSelectedRepeatCount(1);
    setDialogMode(mode);
  }

  function handleModelChange(encoded: string) {
    const sep = encoded.indexOf("\0");
    if (sep < 0) return;
    const nextProviderId = encoded.slice(0, sep);
    const nextModelId = encoded.slice(sep + 1);
    setSelectedProviderId(nextProviderId);
    setSelectedModelId(nextModelId);

    const nextOption = rerunConfig?.providers
      .find((provider) => provider.id === nextProviderId)
      ?.models?.find((item) => item.id === nextModelId);
    const nextLevels = nextOption?.reasoningEnabled === false ? [] : nextOption?.reasoningEfforts ?? [];
    if (!nextLevels.length) {
      setSelectedEffort("");
      return;
    }
    if (selectedEffort && nextLevels.some((item) => item.level === selectedEffort)) {
      return;
    }
    const occupied = new Set(adding ? [] : rerunConfig?.occupiedKeys ?? []);
    if (!occupied.has(targetKey(nextProviderId, nextModelId, ""))) {
      setSelectedEffort("");
      return;
    }
    const available = nextLevels.find((item) => !occupied.has(targetKey(nextProviderId, nextModelId, item.level)));
    setSelectedEffort(available?.level ?? "");
  }

  return (
    <>
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-line/80 px-3 dark:border-white/[0.06]">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {dragHandle}
        <span
          role="img"
          aria-label={statusLabel ?? STATUS_TEXT[cell.status]}
          title={statusLabel ?? STATUS_TEXT[cell.status]}
          style={liveColor && cell.status === "running" ? { backgroundColor: liveColor } : undefined}
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${
            cell.status === "warming_up"
              ? "dot-live bg-amber-500 dark:bg-amber-400"
              : live
                ? "dot-live bg-accent"
                : cell.status === "completed"
                  ? "bg-emerald-500 dark:bg-emerald-400"
                  : cell.status === "error"
                    ? "bg-rose-500 dark:bg-rose-400"
                    : "bg-fg-faint"
          }`}
        />
        <ModelName name={cell.modelName} />
        <EngineTag engine={engine} />
      </div>
      <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
        {cell.attempt && cell.repeatCount && cell.repeatCount > 1 ? (
          <span className="font-mono text-[11px] text-fg-faint">{cell.attempt}/{cell.repeatCount}</span>
        ) : null}
        {live && onStop ? (
          <button
            type="button"
            data-export-ignore="true"
            onClick={onStop}
            aria-label="停止生成"
            title="停止生成"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-500 text-white transition-colors hover:bg-rose-400"
          >
            <Square size={12} />
          </button>
        ) : onRun ? (
          <button
            ref={runButtonRef}
            type="button"
            data-export-ignore="true"
            disabled={runDisabled}
            onClick={() => {
              if (canConfigureRerun) {
                openDialog("rerun");
              } else {
                onRun();
              }
            }}
            aria-label={actionLabel}
            title={canConfigureRerun ? "再跑几次：选择模型、思考档位和运行次数" : actionLabel}
            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              actionLabel === "运行"
                ? "bg-accent text-accent-fg hover:bg-accent-hover"
                : "border border-line bg-surface/70 text-fg hover:border-fg-faint hover:text-fg-strong"
            }`}
          >
            {actionLabel === "运行" ? <Play size={11} /> : <RotateCcw size={11} />}
          </button>
        ) : null}
        {onAdd && rerunConfig && (
          <button ref={addButtonRef} type="button" data-export-ignore="true" aria-label="添加卡片"
            title={addDisabled ? "最多同时展示 4 张卡片，运行结束后可添加" : "添加卡片"}
            disabled={addDisabled} onClick={() => openDialog("add")}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-surface/70 text-fg transition-colors hover:border-fg-faint hover:text-fg-strong disabled:cursor-not-allowed disabled:opacity-40">
            <Plus size={12} />
          </button>
        )}
        {onRemove && (
          <button type="button" data-export-ignore="true" aria-label="删除卡片" title="临时删除卡片，历史回放仍会展示" onClick={onRemove}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-line bg-surface/70 text-fg-muted transition-colors hover:border-rose-300 hover:bg-rose-500/10 hover:text-rose-500 dark:hover:border-rose-400/40">
            <Trash2 size={12} />
          </button>
        )}
      </div>
    </header>
    {dialogOpen && rerunConfig && createPortal(
      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        onClose={() => setDialogMode(null)}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setDialogMode(null);
        }}
        className="m-auto w-[calc(100%_-_2rem)] max-w-sm rounded-2xl border border-line bg-popover p-5 text-fg shadow-popover backdrop:bg-slate-900/45 backdrop:backdrop-blur-sm dark:backdrop:bg-black/65"
      >
        <form onSubmit={(event) => {
          event.preventDefault();
          if (dialogDisabled || isDuplicate) return;
          setDialogMode(null);
          const selection = {
            providerId: selectedProviderId,
            modelId: selectedModelId,
            effort: selectedEffort,
          };
          if (adding) onAdd?.(selection);
          else onRun?.({ ...selection, repeatCount: selectedRepeatCount });
        }}>
          <div className="flex items-center justify-between gap-3">
            <h4 id={dialogTitleId} className="text-sm font-semibold text-fg-strong">{adding ? "添加卡片" : "再跑几次"}</h4>
            <button type="button" aria-label="关闭" onClick={() => setDialogMode(null)} className="rounded-lg p-1 text-fg-muted hover:bg-surface">
              <X size={16} />
            </button>
          </div>
          <label htmlFor={modelSelectId} className="mb-2 mt-4 block text-xs font-medium text-fg-strong">模型</label>
          <select
            id={modelSelectId}
            autoFocus
            value={modelOptionValue(selectedProviderId, selectedModelId)}
            onChange={(event) => handleModelChange(event.target.value)}
            className="w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-fg-strong"
          >
            {!hasCurrentInGroups && (
              <option value={modelOptionValue(rerunConfig.current.providerId, rerunConfig.current.modelId)}>
                {cell.modelName}
              </option>
            )}
            {providerGroups.map((provider) => (
              <optgroup key={provider.id} label={provider.name}>
                {(provider.models ?? []).map((item) => (
                  <option key={`${provider.id}:${item.id}`} value={modelOptionValue(provider.id, item.id)}>
                    {item.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          {levels.length > 0 && (
            <>
              <label htmlFor={effortSelectId} className="mb-2 mt-4 block text-xs font-medium text-fg-strong">思考档位</label>
              <select
                id={effortSelectId}
                value={selectedEffort}
                onChange={(event) => setSelectedEffort(event.target.value)}
                className="w-full rounded-lg border border-line bg-panel px-3 py-2 text-sm text-fg-strong"
              >
                <option value="">默认</option>
                {levels.map((item) => (
                  <option key={item.level} value={item.level}>{item.level === "off" ? "关闭思考" : item.level}</option>
                ))}
              </select>
            </>
          )}
          {isDuplicate ? (
            <p className="mt-2.5 text-xs text-rose-600 dark:text-rose-300">已有相同模型和思考档位的卡片，请选择其他模型或档位。</p>
          ) : (
            <div className="mt-2.5 flex flex-wrap items-center gap-x-1 gap-y-2 text-xs text-fg-muted">
              {adding ? (rerunConfig.addWithoutRun ? "新卡片从空白对话开始，已有卡片的问答保留。" : "新卡片独立运行 1 次，保留当前卡片的结果。") : <>
                <label htmlFor={repeatSelectId}>这张卡片再跑</label>
                <select id={repeatSelectId} aria-label="再跑次数" value={selectedRepeatCount}
                  disabled={dialogDisabled || rerunConfig.repeatable === false}
                  onChange={(event) => setSelectedRepeatCount(Number(event.target.value) as RunRepeatCount)}
                  className="rounded-md border border-line bg-panel px-2 py-1 text-xs text-fg-strong disabled:opacity-50">
                  {(rerunConfig.repeatable === false ? [1] : [1, 2, 3, 4, 5]).map((count) => <option key={count} value={count}>{count} 次</option>)}
                </select>
                <span>，其他卡片保留原结果。</span>
              </>}
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => setDialogMode(null)} className="rounded-lg border border-line px-3 py-2 text-xs hover:bg-surface">取消</button>
            <button type="submit" disabled={dialogDisabled || isDuplicate} className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-40">
              {adding ? <Plus size={12} /> : <RotateCcw size={12} />}{adding ? (rerunConfig.addWithoutRun ? "添加卡片" : "添加并运行") : `再跑 ${selectedRepeatCount} 次`}
            </button>
          </div>
        </form>
      </dialog>,
      document.body,
    )}
    </>
  );
}
