import { CASE_KIND_LABELS, CHAT_CASE_ID } from "@shared/constants";
import { filterHistory, formatHistoryResultSource, historyItemStats, historyResultSource, type HistoryFilters } from "@shared/history";
import type { CaseModelRunResult, RunSummary } from "@shared/types";
import { ChevronDown, ChevronLeft, ChevronRight, History, Play, Search, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../api/client";
import { EngineTag } from "../components/EngineTag";
import { fmtContextLabel, fmtMemoryShort, fmtMs, fmtPrefill, fmtSpeed } from "../lib/format";

const PAGE_SIZE = 20;
const number = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString("zh-CN");
const statusText: Record<CaseModelRunResult["status"], string> = {
  pending: "等待", warming_up: "预热中", running: "进行中", completed: "完成", error: "失败", aborted: "已停止",
};
function when(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}

export function HistoryPage({ onReplay }: { onReplay: (id: string) => Promise<void> }) {
  const [items, setItems] = useState<RunSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filters, setFilters] = useState<HistoryFilters>({ query: "", status: "all", kind: "all", order: "newest" });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");

  const reload = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const next = await api.runs(signal);
      if (signal?.aborted) return;
      setItems(next);
      const ids = new Set(next.map((item) => item.id));
      setSelected((prev) => new Set([...prev].filter((id) => ids.has(id))));
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [reload]);

  const filtered = useMemo(() => filterHistory(items, filters), [items, filters]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const allSelected = visible.length > 0 && visible.every((item) => selected.has(item.id));
  const disabled = busy || loading || openingId != null;
  const counts = useMemo(() => ({
    completed: items.filter((item) => item.status === "completed").length,
    error: items.filter((item) => item.status === "error").length,
    aborted: items.filter((item) => item.status === "aborted").length,
  }), [items]);

  function updateFilters(patch: Partial<HistoryFilters>) {
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
  }
  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function togglePage() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of visible) { if (allSelected) next.delete(item.id); else next.add(item.id); }
      return next;
    });
  }
  async function remove(ids: string[]) {
    if (!ids.length || disabled) return;
    setBusy(true);
    setError("");
    try {
      if (ids.length === 1) await api.deleteRun(ids[0]); else await api.deleteRuns(ids);
      const removed = new Set(ids);
      setItems((prev) => prev.filter((item) => !removed.has(item.id)));
      setSelected((prev) => new Set([...prev].filter((id) => !removed.has(id))));
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    } finally { setBusy(false); }
  }
  async function clearAll() {
    if (disabled) return;
    setBusy(true);
    setError("");
    try {
      await api.clearRuns();
      setItems([]); setSelected(new Set()); setConfirmClear(false); setPage(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "清空失败");
    } finally { setBusy(false); }
  }
  function closeClearDialog() {
    if (busy) return;
    setConfirmClear(false);
    setError("");
  }
  async function replay(id: string) {
    if (disabled) return;
    setOpeningId(id);
    setError("");
    try { await onReplay(id); }
    catch (err) { setError(err instanceof Error ? err.message : "回放失败"); }
    finally { setOpeningId(null); }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "记录总数", value: items.length, color: "text-fg-strong" },
          { label: "完成", value: counts.completed, color: "text-emerald-600 dark:text-emerald-300" },
          { label: "失败", value: counts.error, color: "text-rose-600 dark:text-rose-300" },
          { label: "已停止", value: counts.aborted, color: "text-fg-muted" },
        ].map((stat) => (
          <div key={stat.label} className="rounded-xl border border-line bg-panel px-4 py-3">
            <div className="text-xs text-fg-muted">{stat.label}</div>
            <div className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${stat.color}`}>{loading ? "—" : stat.value}</div>
          </div>
        ))}
      </div>

      <section className="rounded-2xl border border-line bg-panel p-3.5">
        <div className="flex flex-wrap gap-2">
          <label className="flex min-w-48 flex-1 items-center gap-2 rounded-lg border border-line bg-surface px-3">
            <Search size={14} className="shrink-0 text-fg-faint" />
            <input aria-label="搜索历史记录" value={filters.query} onChange={(event) => updateFilters({ query: event.target.value })} placeholder="搜索用例、模型或记录 ID" className="w-full bg-transparent py-2 text-sm text-fg-strong outline-none" />
          </label>
          <select aria-label="筛选运行状态" value={filters.status} onChange={(event) => updateFilters({ status: event.target.value as HistoryFilters["status"] })} className={selectCls}>
            <option value="all">全部状态</option><option value="completed">完成</option><option value="error">失败</option><option value="aborted">已停止</option>
          </select>
          <select aria-label="筛选用例类型" value={filters.kind} onChange={(event) => updateFilters({ kind: event.target.value as HistoryFilters["kind"] })} className={selectCls}>
            <option value="all">全部类型</option>
            {Object.entries(CASE_KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select aria-label="记录排序" value={filters.order} onChange={(event) => updateFilters({ order: event.target.value as HistoryFilters["order"] })} className={selectCls}>
            <option value="newest">最新在前</option><option value="oldest">最早在前</option>
          </select>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-2 text-fg-muted">
            <input type="checkbox" checked={allSelected} disabled={disabled || !visible.length} onChange={togglePage} /> 选择当前页
          </label>
          <span className="text-fg-faint">筛选出 {filtered.length} 条{selected.size ? ` · 已选 ${selected.size} 条` : ""}</span>
          <button type="button" disabled={disabled || !selected.size} onClick={() => void remove([...selected])} className="text-rose-600 disabled:opacity-40 dark:text-rose-300">删除所选</button>
          {!!selected.size && <button type="button" disabled={disabled} onClick={() => setSelected(new Set())} className="text-fg-muted">取消选择</button>}
          <div className="ml-auto flex items-center gap-3">
            <button type="button" disabled={disabled || !items.length} onClick={() => { setError(""); setConfirmClear(true); }} className="text-fg-muted hover:text-rose-600 disabled:opacity-40">清空全部</button>
          </div>
        </div>
      </section>

      {error && !confirmClear && <p role="alert" className="rounded-xl border border-rose-400/30 bg-rose-500/5 p-3 text-sm text-rose-600 dark:text-rose-300">{error}</p>}
      {loading && <p className="py-12 text-center text-sm text-fg-muted">正在加载历史记录…</p>}
      {!loading && !error && !filtered.length && <div className="rounded-2xl border border-dashed border-line py-16 text-center text-fg-faint"><History size={28} className="mx-auto mb-3 opacity-60" /><p className="text-sm">{items.length ? "没有符合条件的记录" : "暂无历史记录"}</p></div>}

      {!loading && visible.map((item) => {
        const chat = item.cases[0]?.id === CHAT_CASE_ID && item.cases[0].kind === "text";
        const { completedCount, fastest, shortest } = historyItemStats(item);
        const planned = item.cases.some((testCase) => testCase.autoSplit) || item.results.some((result) => result.stageCount > 0);
        return (
          <article key={item.id} className={`overflow-hidden rounded-2xl border bg-panel shadow-card ${selected.has(item.id) ? "border-accent/60" : "border-line"}`}>
            <div className="p-4 sm:p-5">
              <div className="flex items-start gap-3">
                <input type="checkbox" aria-label={`选择 ${item.caseTitles.join("、")} ${when(item.createdAt)}`} checked={selected.has(item.id)} disabled={disabled} onChange={() => toggle(item.id)} className="mt-1 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-fg-strong">{item.caseTitles.join(" · ") || "未命名用例"}</h2>
                    <StatusBadge status={item.status} />
                  </div>
                  <div className="mt-1 text-xs tabular-nums text-fg-faint">{when(item.createdAt)}</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button type="button" disabled={disabled} onClick={() => void replay(item.id)} className={`${buttonCls} border-accent/25 text-accent-text`}><Play size={12} />{openingId === item.id ? "加载中…" : chat ? "继续对比" : "回放"}</button>
                  <button type="button" aria-label={`删除 ${item.caseTitles.join("、")} ${when(item.createdAt)}`} disabled={disabled} onClick={() => void remove([item.id])} className="rounded-lg p-2 text-fg-faint hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-40"><Trash2 size={14} /></button>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] text-fg-muted">
                {[...new Set(item.cases.map((testCase) => CASE_KIND_LABELS[testCase.kind]))].map((label) => <span key={label} className={badgeCls}>{label}</span>)}
                <span className={badgeCls}>{item.executionMode === "parallel" ? "并发" : item.executionMode === "manual" ? "手动" : "串行"}</span>
                <span className={badgeCls}>{item.warmup ? "预热" : "未预热"}</span>
                {chat && <span className={badgeCls}>{item.results.length} 轮问答</span>}
                {item.cases.some((testCase) => testCase.kind === "context-speed") && (
                  <span className={badgeCls}>{item.repeatCount > 1 ? item.cases.some((testCase) => testCase.kind === "visual") ? `连跑 ${item.repeatCount} 次` : `${item.repeatCount} 次均值` : "单次"}</span>
                )}
                {item.cases.some((testCase) => testCase.kind === "visual") && <span className={badgeCls}>{planned ? "规划执行" : "一次执行"}</span>}
              </div>
              <div className="mt-3 space-y-1 text-sm leading-5 text-fg-muted">
                {item.modelNames.map((name, index) => <div key={`${index}-${name}`} className="break-words">{name}</div>)}
              </div>
              <div className="mt-4 grid grid-cols-1 gap-3 border-t border-line/70 pt-3 text-xs sm:grid-cols-3">
                <Metric label="完成" value={`${completedCount} / ${item.results.length}`} />
                <Metric
                  label="最快 Token 输出速度"
                  value={fastest ? fmtSpeed(fastest.metrics) : "—"}
                  detail={fastest && <ResultSource item={item} result={fastest} />}
                />
                <Metric
                  label="最小耗时"
                  value={shortest ? fmtMs(shortest.metrics?.totalMs) : "—"}
                  detail={shortest && <ResultSource item={item} result={shortest} />}
                />
              </div>
            </div>
            <details className="group border-t border-line/70">
              <summary className="flex cursor-pointer list-none items-center justify-between bg-surface/40 px-4 py-2.5 text-xs text-fg-muted transition-colors hover:text-fg-strong sm:px-5 [&::-webkit-details-marker]:hidden">
                查看 {item.results.length} 项结果与参数
                <ChevronDown size={14} className="transition-transform group-open:rotate-180" />
              </summary>
              <RunDetails item={item} />
            </details>
          </article>
        );
      })}

      {!loading && filtered.length > 0 && <div className="flex items-center justify-between gap-3 py-2 text-xs text-fg-muted">
        <span>共 {filtered.length} 条 · 每页 {PAGE_SIZE} 条</span>
        <div className="flex items-center gap-3">
          <button type="button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} className={buttonCls} aria-label="上一页"><ChevronLeft size={14} /></button>
          <span>{currentPage} / {pageCount}</span>
          <button type="button" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)} className={buttonCls} aria-label="下一页"><ChevronRight size={14} /></button>
        </div>
      </div>}

      {confirmClear && <ClearAllDialog
        count={items.length}
        busy={busy}
        error={error}
        onConfirm={() => void clearAll()}
        onClose={closeClearDialog}
      />}
    </div>
  );
}

function RunDetails({ item }: { item: RunSummary }) {
  return <div className="p-4 sm:p-5">
    <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-xs leading-5 text-fg-muted">
      {item.cases.map((testCase) => <span key={testCase.id}>
        <span className="font-medium text-fg-strong">{testCase.title}</span>
        {testCase.renderMode && ` · ${testCase.renderMode.toUpperCase()}`}
        {testCase.contextLengths?.length ? ` · 档位 ${testCase.contextLengths.map((length) => fmtContextLabel(length)).join(" / ")}` : ""}
        {testCase.kind !== "context-speed" && ` · 用例窗口 ${testCase.contextWindow ? number(testCase.contextWindow) : "—"} · 用例输出上限 ${testCase.maxTokens ? number(testCase.maxTokens) : "—"}`}
        {!!testCase.attachmentNames?.length && ` · 附件 ${testCase.attachmentNames.join("、")}`}
      </span>)}
    </div>
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full min-w-[1000px] text-left text-xs">
        <thead className="border-b border-line bg-surface/60 text-fg-muted"><tr>
          {["模型 / 用例", "状态", "首字延迟", "输出速度", "预填充速度", "耗时", "输入 tokens", "正文 / 思考", "内存增量", "阶段"].map((label) => <th key={label} className="whitespace-nowrap px-3 py-2.5 font-medium">{label}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-line">
          {item.results.map((result, index) => {
            const testCase = item.cases.find((row) => row.id === result.caseId);
            const model = item.models.find((row) => row.id === result.modelId);
            const metrics = result.metrics;
            const estimated = metrics?.tokenCountSource === "estimated" ? "~" : "";
            const phaseCount = result.stageCount || (testCase?.autoSplit ? 3 : 0);
            return <tr key={`${result.modelId}-${result.caseId}-${result.contextLength ?? index}`} className="align-top text-fg">
              <td className="max-w-72 px-3 py-3">
                <div className="break-words font-medium leading-5 text-fg-strong">{result.modelName}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-faint">
                  <span>{testCase?.title ?? result.caseId}{result.contextLength ? ` · ${fmtContextLabel(result.contextLength)}` : ""}</span>
                  {model && <span>{model.isLocal ? "本地" : "云端"}</span>}<EngineTag engine={model?.engine} />
                  {(result.startedAt || result.completedAt) && <time dateTime={result.startedAt ?? result.completedAt} className="tabular-nums">{when((result.startedAt ?? result.completedAt)!)}</time>}
                </div>
                {result.errorMessage && <p className="mt-1 break-words leading-5 text-rose-600 dark:text-rose-300">{result.errorMessage}</p>}
              </td>
              <td className="px-3 py-3"><StatusBadge status={result.status} />{result.status === "completed" && !result.hasAnswer && <div className="mt-1 whitespace-nowrap text-amber-600 dark:text-amber-300">无正文</div>}</td>
              <td className={metricCellCls}>{fmtMs(metrics?.ttftMs)}</td>
              <td className={metricCellCls}>{fmtSpeed(metrics)}</td>
              <td className={metricCellCls}>{fmtPrefill(metrics)}</td>
              <td className={metricCellCls}>{fmtMs(metrics?.totalMs)}</td>
              <td className={metricCellCls}>{metrics?.promptTokens != null ? estimated + number(metrics.promptTokens) : "—"}</td>
              <td className={metricCellCls}>{metrics ? `${estimated}${number(metrics.answerTokens)} / ${estimated}${number(metrics.thinkingTokens)}` : "—"}</td>
              <td className={metricCellCls}>{metrics?.processMemoryDeltaMb != null ? `+${fmtMemoryShort(Math.max(0, metrics.processMemoryDeltaMb))}` : "—"}</td>
              <td className={metricCellCls}>{phaseCount ? `${result.completedStageCount} / ${phaseCount}` : "—"}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <div className="mt-2 break-all font-mono text-[10px] text-fg-faint">记录 ID：{item.id}</div>
  </div>;
}

function StatusBadge({ status }: { status: CaseModelRunResult["status"] }) {
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${status === "completed"
    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : status === "error"
      ? "bg-rose-500/10 text-rose-600 dark:text-rose-300" : "bg-surface text-fg-muted"}`}>{statusText[status]}</span>;
}
function ClearAllDialog({ count, busy, error, onConfirm, onClose }: {
  count: number;
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    cancelRef.current?.focus();
    return () => { dialog?.close(); previous?.focus(); };
  }, []);
  return createPortal(
    <dialog ref={dialogRef} aria-labelledby={titleId} aria-describedby={descriptionId} onClose={onClose}
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}
      className="m-auto w-[calc(100%_-_2rem)] max-w-md rounded-2xl border border-line bg-popover p-5 text-fg shadow-popover backdrop:bg-slate-900/45 backdrop:backdrop-blur-sm dark:backdrop:bg-black/65">
      <div className="flex items-start justify-between gap-3">
        <h4 id={titleId} className="text-sm font-semibold text-fg-strong">清空全部历史记录</h4>
        <button type="button" aria-label="关闭清空确认弹窗" disabled={busy} onClick={onClose} className="rounded-lg p-1 text-fg-muted hover:bg-surface disabled:opacity-40"><X size={16} /></button>
      </div>
      <p id={descriptionId} className="mt-3 text-sm leading-6 text-fg-muted">
        将删除全部 <span className="font-semibold text-fg-strong">{count}</span> 条历史记录，删除后无法恢复。
      </p>
      {error && <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/5 p-2.5 text-xs text-rose-600 dark:text-rose-300">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button ref={cancelRef} type="button" disabled={busy} onClick={onClose} className="rounded-lg border border-line px-3 py-2 text-xs hover:bg-surface disabled:opacity-40">取消</button>
        <button type="button" disabled={busy} onClick={onConfirm} className="rounded-lg bg-rose-600 px-3 py-2 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-40">{busy ? "清空中…" : "确认清空"}</button>
      </div>
    </dialog>, document.body,
  );
}

type RunResult = RunSummary["results"][number];

function ResultSource({ item, result }: { item: RunSummary; result: RunResult }) {
  const label = formatHistoryResultSource(historyResultSource(item, result));
  return <>
    <span className="min-w-0 truncate text-fg-muted" title={result.modelName}>{result.modelName}</span>
    <span className="shrink-0 rounded-md border border-line bg-surface/60 px-1.5 py-px text-[10px] leading-4 text-fg-faint">
      {label}{result.contextLength ? ` · ${fmtContextLabel(result.contextLength)} 档` : ""}
    </span>
  </>;
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-fg-faint">{label}</div>
      <div className="mt-1 font-mono text-sm font-medium tabular-nums text-fg-strong">{value}</div>
      {detail && <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11px] leading-4">{detail}</div>}
    </div>
  );
}

const buttonCls = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-panel px-3 py-1.5 text-xs text-fg-muted transition-colors hover:border-fg-faint hover:text-fg-strong disabled:cursor-not-allowed disabled:opacity-40";
const selectCls = "rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg outline-none focus:border-accent";
const badgeCls = "rounded-md border border-line bg-surface/60 px-2 py-0.5";
const metricCellCls = "whitespace-nowrap px-3 py-3 font-mono tabular-nums";
