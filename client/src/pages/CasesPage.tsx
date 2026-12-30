import { CASE_KIND_LABELS, CASE_KIND_ORDER, CHAT_CASE_ID, CONTEXT_TIERS, DEFAULT_CONTEXT_LENGTHS, RENDER_MODE_LABELS } from "@shared/constants";
import type { CaseKind, TestCase, VisualRenderMode } from "@shared/types";
import { AlertTriangle, Check, CopyPlus, GripVertical, Pencil, Play, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import { fmtContextLabel } from "../lib/format";
import { caseToneStyle } from "../lib/caseTone";

interface Props {
  cases: TestCase[];
  onChanged: () => Promise<void>;
  onRun: (id: string) => void;
}

const EMPTY_VISUAL: TestCase = {
  id: "",
  title: "",
  kind: "visual",
  hidden: false,
  renderMode: "svg",
  autoSplit: false,
  description: "",
  messages: [{ role: "user", content: "" }],
};

interface PendingBuiltinSave {
  source: "inline" | "editor";
  payload: TestCase;
}

function slug(input: string): string {
  const base = input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  return base || `case-${Date.now().toString(36)}`;
}

function uniqueCustomId(baseId: string, existing: TestCase[]): string {
  const taken = new Set(existing.map((item) => item.id));
  const cleanBase = baseId.slice(0, 96);
  let candidate = `${cleanBase}-custom`;
  let seq = 2;
  while (taken.has(candidate)) {
    candidate = `${cleanBase}-custom-${seq}`;
    seq += 1;
  }
  return candidate;
}

export function CasesPage({ cases, onChanged, onRun }: Props) {
  const [kindFilter, setKindFilter] = useState<CaseKind | "all">("all");
  const [activeId, setActiveId] = useState<string>("");
  const [editor, setEditor] = useState<TestCase | null>(null);
  const [error, setError] = useState("");

  // 详情页提示词直接编辑状态
  const [promptDraft, setPromptDraft] = useState<TestCase["messages"]>([]);
  const [promptSaving, setPromptSaving] = useState(false);
  const [promptSaved, setPromptSaved] = useState(false);
  const [promptError, setPromptError] = useState("");
  const [togglingHidden, setTogglingHidden] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [pendingBuiltinSave, setPendingBuiltinSave] = useState<PendingBuiltinSave | null>(null);
  const [builtinSavingAction, setBuiltinSavingAction] = useState<"overwrite" | "copy" | null>(null);
  const [draggingMessageIndex, setDraggingMessageIndex] = useState<number | null>(null);
  const [dragOverMessageIndex, setDragOverMessageIndex] = useState<number | null>(null);
  const messageDragIndexRef = useRef<number | null>(null);
  const messageHandleRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingMessageFocusRef = useRef<number | null>(null);

  const filtered = useMemo(
    () => cases.filter((item) => kindFilter === "all" || item.kind === kindFilter),
    [cases, kindFilter],
  );

  const active = filtered.find((item) => item.id === activeId) ?? filtered[0] ?? null;

  useEffect(() => {
    setPromptDraft(active ? active.messages.map((msg) => ({ ...msg })) : []);
    setPromptError("");
    setPromptSaved(false);
  }, [active]);

  useEffect(() => {
    const index = pendingMessageFocusRef.current;
    if (index == null || !editor) return;
    pendingMessageFocusRef.current = null;
    messageHandleRefs.current[index]?.focus();
  }, [editor?.messages]);

  const promptDirty = useMemo(() => {
    if (!active) return false;
    if (promptDraft.length !== active.messages.length) return true;
    return promptDraft.some(
      (msg, index) => msg.role !== active.messages[index]?.role || msg.content !== active.messages[index]?.content,
    );
  }, [active, promptDraft]);

  async function commitInlinePromptSave(payload: TestCase) {
    setPromptSaving(true);
    setPromptError("");
    try {
      await api.updateCase(payload.id, payload);
      await onChanged();
      setPromptSaved(true);
      window.setTimeout(() => setPromptSaved(false), 1800);
    } catch (err) {
      setPromptError(err instanceof Error ? err.message : String(err));
    } finally {
      setPromptSaving(false);
    }
  }

  async function savePromptInline() {
    if (!active || !promptDirty || promptSaving) return;
    const payload: TestCase = { ...active, messages: promptDraft };
    if (active.builtin) {
      setPendingBuiltinSave({ source: "inline", payload });
      return;
    }
    await commitInlinePromptSave(payload);
  }

  function resetPromptInline() {
    if (!active) return;
    setPromptDraft(active.messages.map((msg) => ({ ...msg })));
    setPromptError("");
  }

  async function setCaseHidden(item: TestCase, hidden: boolean) {
    if (togglingHidden || !!item.hidden === hidden) return;
    setTogglingHidden(true);
    setPromptError("");
    try {
      await api.updateCase(item.id, { ...item, hidden: hidden ? true : undefined });
      await onChanged();
    } catch (err) {
      setPromptError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingHidden(false);
    }
  }

  async function handleDropCase(targetId: string) {
    const sourceId = draggingId;
    setDraggingId(null);
    setDragOverId(null);
    if (!sourceId || sourceId === targetId) return;
    const ids = cases.map((item) => item.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, sourceId);
    try {
      await api.reorderCases(ids);
      await onChanged();
    } catch (err) {
      setPromptError(err instanceof Error ? err.message : String(err));
    }
  }

  function openEditor(seed: TestCase) {
    setError("");
    setDraggingMessageIndex(null);
    setDragOverMessageIndex(null);
    messageDragIndexRef.current = null;
    pendingMessageFocusRef.current = null;
    setEditor(structuredClone(seed));
  }

  function moveEditorMessage(from: number, to: number, focusHandle = false) {
    if (!editor || from === to) return;
    if (from < 0 || to < 0 || from >= editor.messages.length || to >= editor.messages.length) return;
    const messages = [...editor.messages];
    const [moved] = messages.splice(from, 1);
    messages.splice(to, 0, moved);
    if (focusHandle) pendingMessageFocusRef.current = to;
    setEditor({ ...editor, messages });
  }

  function cloneCase(item: TestCase) {
    let id = `${item.id}-copy`;
    while (cases.some((row) => row.id === id)) id = `${id}-${Math.random().toString(36).slice(2, 4)}`;
    openEditor({ ...structuredClone(item), id, title: `${item.title}（副本）`, builtin: false, hidden: false });
  }

  async function commitEditorSave(payload: TestCase, isUpdate: boolean) {
    try {
      if (isUpdate) await api.updateCase(payload.id, payload);
      else await api.createCase(payload);
      setEditor(null);
      await onChanged();
      setActiveId(payload.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function save() {
    if (!editor) return;
    setError("");
    if (!editor.title.trim()) {
      setError("标题不能为空");
      return;
    }
    if (editor.kind !== "context-speed") {
      for (const value of [editor.contextWindow, editor.maxTokens]) {
        if (value != null && (!Number.isSafeInteger(value) || value <= 0)) {
          setError("Token 数量必须是正整数，或留空使用模型配置");
          return;
        }
      }
      if (editor.contextWindow != null && editor.maxTokens != null && editor.maxTokens >= editor.contextWindow) {
        setError("输出 token 上限必须小于上下文窗口，以便保留输入空间");
        return;
      }
    }
    const payload: TestCase = {
      ...editor,
      builtin: false,
      hidden: editor.hidden ? true : undefined,
      contextWindow: editor.kind !== "context-speed" ? editor.contextWindow : undefined,
      maxTokens: editor.kind !== "context-speed" ? editor.maxTokens : undefined,
      contextLengths:
        editor.kind === "context-speed"
          ? editor.contextLengths?.length
            ? editor.contextLengths
            : [...DEFAULT_CONTEXT_LENGTHS]
          : undefined,
      renderMode: editor.kind === "visual" ? editor.renderMode ?? "svg" : undefined,
      autoSplit: editor.kind === "visual" && editor.autoSplit ? true : undefined,
    };
    const existing = cases.find((item) => item.id === payload.id);
    if (existing?.builtin) {
      setPendingBuiltinSave({ source: "editor", payload });
      return;
    }
    await commitEditorSave(payload, !!existing);
  }

  async function confirmPendingBuiltinSave() {
    if (!pendingBuiltinSave || builtinSavingAction) return;
    const target = pendingBuiltinSave;
    setBuiltinSavingAction("overwrite");
    try {
      if (target.source === "inline") {
        await commitInlinePromptSave(target.payload);
      } else {
        await commitEditorSave(target.payload, true);
      }
      setPendingBuiltinSave(null);
    } finally {
      setBuiltinSavingAction(null);
    }
  }

  async function savePendingAsCustom() {
    if (!pendingBuiltinSave || builtinSavingAction) return;
    const target = pendingBuiltinSave;
    setBuiltinSavingAction("copy");
    const customId = uniqueCustomId(target.payload.id, cases);
    const baseTitle = target.payload.title.trim();
    const customPayload: TestCase = {
      ...target.payload,
      id: customId,
      title: baseTitle.endsWith("（自建）") ? baseTitle : `${baseTitle}（自建）`,
      builtin: false,
      hidden: undefined,
    };
    try {
      await api.createCase(customPayload);
      setPendingBuiltinSave(null);
      if (target.source === "editor") setEditor(null);
      await onChanged();
      setActiveId(customId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (target.source === "inline") setPromptError(message);
      else setError(message);
      setPendingBuiltinSave(null);
    } finally {
      setBuiltinSavingAction(null);
    }
  }

  function toggleTier(tokens: number) {
    if (!editor) return;
    const current = editor.contextLengths ?? [...DEFAULT_CONTEXT_LENGTHS];
    const next = current.includes(tokens)
      ? current.filter((item) => item !== tokens)
      : [...current, tokens].sort((a, b) => a - b);
    if (!next.length) return;
    setEditor({ ...editor, contextLengths: next });
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-fg-strong">用例库</h1>
          <p className="mt-1 text-sm text-fg-muted">聚焦「上下文测速」、「画面展示」与「文本生成」三类测试。</p>
        </div>
        <button
          type="button"
          onClick={() => openEditor({ ...EMPTY_VISUAL, id: `custom-${Date.now().toString(36)}` })}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-accent-fg transition-colors hover:bg-accent-hover"
        >
          <Plus size={14} /> 新建用例
        </button>
      </header>

      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="space-y-3">
          <div className="flex flex-wrap gap-1">
            <Filter active={kindFilter === "all"} onClick={() => setKindFilter("all")}>全部</Filter>
            {CASE_KIND_ORDER.map((id) => (
              <Filter key={id} active={kindFilter === id} onClick={() => setKindFilter(id)}>
                {CASE_KIND_LABELS[id]}
              </Filter>
            ))}
          </div>

          <div className="space-y-1.5">
            {filtered.map((item) => {
              const selected = active?.id === item.id;
              const isDragging = draggingId === item.id;
              const isDragOver = dragOverId === item.id && draggingId !== item.id;
              const tone = caseToneStyle(item);
              return (
                <div
                  key={item.id}
                  draggable
                  onDragStart={(event) => {
                    setDraggingId(item.id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", item.id);
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    if (dragOverId !== item.id) setDragOverId(item.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverId === item.id) setDragOverId(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    void handleDropCase(item.id);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  onClick={() => setActiveId(item.id)}
                  className={`group flex cursor-pointer items-start gap-2 rounded-xl border px-2.5 py-2.5 text-left transition-all ${
                    isDragOver
                      ? "border-accent bg-accent/[0.06] ring-1 ring-accent/40"
                      : selected
                        ? `${tone.selected} shadow-card`
                        : "border-line/80 bg-panel/55 text-fg hover:border-fg-faint hover:bg-panel dark:border-white/[0.08] dark:bg-ink/60"
                  } ${item.hidden ? "opacity-65" : ""} ${isDragging ? "scale-[0.98] opacity-40" : ""}`}
                >
                  <span
                    title="拖动调整顺序"
                    className={`mt-0.5 shrink-0 cursor-grab transition-colors active:cursor-grabbing ${
                      selected ? "" : "text-fg-faint/60 group-hover:text-fg-muted"
                    }`}
                  >
                    <GripVertical size={14} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-sm font-medium" title={item.title}>{item.title}</span>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${tone.tag}`}>
                          {tone.label}
                        </span>
                      </div>
                      <CaseSourceBadge builtin={item.builtin} compact />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-faint">
                      {item.hidden && (
                        <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] font-normal text-fg-faint dark:bg-white/[0.06]">
                          已隐藏
                        </span>
                      )}
                      <span>{CASE_KIND_LABELS[item.kind]}</span>
                      {item.kind === "visual" && item.autoSplit && (
                        <>
                          <span>·</span>
                          <span>规划执行</span>
                        </>
                      )}
                      {item.kind === "context-speed" && (
                        <>
                          <span>·</span>
                          <span>{(item.contextLengths ?? DEFAULT_CONTEXT_LENGTHS).length} 档</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <p className="rounded-xl border border-dashed border-line py-8 text-center text-xs text-fg-faint">没有用例</p>
            )}
          </div>
        </aside>

        {active ? (
          <section className="rounded-2xl border border-line bg-panel p-6 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs text-fg-faint">
                  <span>{CASE_KIND_LABELS[active.kind]}</span>
                  {active.kind === "visual" && active.renderMode && (
                    <>
                      <span>·</span>
                      <span>{RENDER_MODE_LABELS[active.renderMode]}</span>
                    </>
                  )}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-semibold text-fg-strong">{active.title}</h2>
                  <CaseSourceBadge builtin={active.builtin} />
                </div>
                {active.description && (
                  <p className="mt-2 text-sm leading-6 text-fg-muted">{active.description}</p>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="上架或隐藏"
                  className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-xs dark:border-white/[0.06] dark:bg-ink/80"
                >
                  <button
                    type="button"
                    disabled={togglingHidden}
                    onClick={() => void setCaseHidden(active, false)}
                    className={`rounded-md px-2.5 py-1.5 transition-colors disabled:opacity-50 ${
                      !active.hidden
                        ? "bg-panel font-medium text-emerald-700 shadow-sm dark:bg-emerald-400/15 dark:text-emerald-300 dark:shadow-none"
                        : "text-fg-muted hover:text-fg-strong"
                    }`}
                  >
                    上架
                  </button>
                  <button
                    type="button"
                    disabled={togglingHidden}
                    onClick={() => void setCaseHidden(active, true)}
                    className={`rounded-md px-2.5 py-1.5 transition-colors disabled:opacity-50 ${
                      active.hidden
                        ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
                        : "text-fg-muted hover:text-fg-strong"
                    }`}
                  >
                    隐藏
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => onRun(active.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-sm font-semibold text-accent-fg transition-colors hover:bg-accent-hover"
                >
                  <Play size={13} /> {active.id === CHAT_CASE_ID ? "去对比" : "去评测"}
                </button>
                <button
                  type="button"
                  onClick={() => openEditor(active)}
                  className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1.5 text-sm text-fg transition-colors hover:border-fg-faint hover:text-fg-strong"
                >
                  <Pencil size={13} /> 编辑
                </button>
                <button
                  type="button"
                  onClick={() => cloneCase(active)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm text-fg transition-colors hover:border-fg-faint hover:text-fg-strong"
                >
                  <CopyPlus size={13} /> 复制
                </button>
                {!active.builtin && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(`删除「${active.title}」？`)) return;
                      await api.deleteCase(active.id);
                      await onChanged();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm text-rose-600 transition-colors hover:bg-rose-500/10 dark:text-rose-300"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>

            {active.kind === "context-speed" && (
              <div className="mt-5 flex flex-wrap items-center gap-2">
                <span className="text-xs text-fg-faint">默认档位：</span>
                {(active.contextLengths ?? DEFAULT_CONTEXT_LENGTHS).map((len) => (
                  <span key={len} className="rounded-lg border border-line bg-surface px-2.5 py-0.5 font-mono text-xs text-fg-strong">
                    {fmtContextLabel(len)}
                  </span>
                ))}
              </div>
            )}

            {(active.kind === "visual" || active.kind === "text") && (
              <div className="mt-4 text-xs text-fg-faint">
                上下文窗口：{active.contextWindow ? `${active.contextWindow} tokens` : "模型配置"}
                <span className="mx-2">·</span>
                输出上限：{active.maxTokens ? `${active.maxTokens} tokens` : "模型配置"}
                {active.kind === "visual" && <span className="ml-2 text-accent-text">{active.autoSplit ? "规划执行 · 3 阶段" : "一次执行"}</span>}
              </div>
            )}

            <div className="mt-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-fg-faint">
                  提示词{active.id === CHAT_CASE_ID ? "（仅对新会话生效）" : active.kind === "context-speed" ? "（保留 {{CONTEXT}} 占位符）" : "（可直接编辑）"}
                </span>
                <div className="flex items-center gap-2">
                  {promptSaved && !promptDirty && (
                    <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                      <Check size={12} /> 已保存
                    </span>
                  )}
                  {promptError && <span className="text-xs text-rose-600 dark:text-rose-300">{promptError}</span>}
                  {promptDirty && (
                    <>
                      <button
                        type="button"
                        disabled={promptSaving}
                        onClick={resetPromptInline}
                        className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-fg-muted transition-colors hover:border-fg-faint hover:text-fg-strong"
                      >
                        <RotateCcw size={11} /> 还原
                      </button>
                      <button
                        type="button"
                        disabled={promptSaving}
                        onClick={() => void savePromptInline()}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
                      >
                        <Save size={11} /> {promptSaving ? "保存中…" : "保存提示词"}
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div className="mt-2 space-y-2.5">
                {promptDraft.map((message, index) => (
                  <div key={index} className="rounded-xl border border-line bg-surface/70 p-3.5 transition-colors focus-within:border-accent/60 dark:border-white/[0.06] dark:bg-ink/80">
                    {(promptDraft.length > 1 || message.role !== "user") && (
                      <div className="mb-1.5 font-mono text-[11px] uppercase tracking-wider text-fg-faint">{message.role}</div>
                    )}
                    <textarea
                      value={message.content}
                      rows={Math.min(14, Math.max(4, message.content.split("\n").length + 1))}
                      onChange={(event) => {
                        const next = promptDraft.map((row, at) => (at === index ? { ...row, content: event.target.value } : row));
                        setPromptDraft(next);
                        setPromptSaved(false);
                      }}
                      className="w-full resize-y bg-transparent text-sm leading-7 text-fg outline-none"
                    />
                  </div>
                ))}
              </div>
            </div>
          </section>
        ) : (
          <div className="rounded-2xl border border-dashed border-line py-16 text-center text-sm text-fg-faint">
            还没有用例，点击右上角「新建用例」添加。
          </div>
        )}
      </div>

      {editor && (
        <div className="fixed inset-0 z-30 overflow-auto bg-slate-900/30 p-4 backdrop-blur-[2px] dark:bg-black/70">
          <div className="mx-auto max-w-2xl rounded-2xl border border-line bg-popover p-6 shadow-popover">
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-semibold text-fg-strong">
                {cases.some((item) => item.id === editor.id) ? "编辑用例" : "新建用例"}
              </h3>
              {(() => {
                const existing = cases.find((item) => item.id === editor.id);
                return existing ? <CaseSourceBadge builtin={existing.builtin} compact /> : null;
              })()}
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <Field label="标题">
                <input
                  value={editor.title}
                  onChange={(event) => setEditor({ ...editor, title: event.target.value, id: editor.id || slug(event.target.value) })}
                  placeholder="例如：霓虹城市天际线（SVG）"
                  className={inputCls}
                />
              </Field>
              <Field label="用例类型">
                <select
                  value={editor.kind}
                  disabled={editor.id === CHAT_CASE_ID}
                  onChange={(event) => {
                    const nextKind = event.target.value as CaseKind;
                    setEditor({
                      ...editor,
                      kind: nextKind,
                      renderMode: nextKind === "visual" ? editor.renderMode ?? "svg" : undefined,
                      contextLengths: nextKind === "context-speed" ? editor.contextLengths ?? [...DEFAULT_CONTEXT_LENGTHS] : undefined,
                    });
                  }}
                  className={inputCls}
                >
                  {CASE_KIND_ORDER.map((id) => <option key={id} value={id}>{CASE_KIND_LABELS[id]}</option>)}
                </select>
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {editor.kind !== "context-speed" && <>
                <Field label="上下文窗口 token 数">
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={editor.contextWindow ?? ""}
                    placeholder="模型配置"
                    onChange={(event) => {
                      const raw = event.target.value.trim();
                      setEditor({ ...editor, contextWindow: raw ? Number(raw) : undefined });
                    }}
                    className={inputCls}
                  />
                </Field>
                <Field label="最大输出 token 数">
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={editor.maxTokens ?? ""}
                    placeholder="模型配置"
                    onChange={(event) => {
                      const raw = event.target.value.trim();
                      setEditor({ ...editor, maxTokens: raw ? Number(raw) : undefined });
                    }}
                    className={inputCls}
                  />
                </Field>
              </>}

              {editor.kind === "visual" ? (
                <Field label="画面渲染方式">
                  <select
                    value={editor.renderMode ?? "svg"}
                    onChange={(event) => {
                      const mode = event.target.value as VisualRenderMode;
                      setEditor({ ...editor, renderMode: mode });
                    }}
                    className={inputCls}
                  >
                    <option value="svg">{RENDER_MODE_LABELS.svg}</option>
                    <option value="html">{RENDER_MODE_LABELS.html}</option>
                    <option value="3d">{RENDER_MODE_LABELS["3d"]}</option>
                  </select>
                </Field>
              ) : editor.kind === "context-speed" ? (
                <Field label="默认上下文档位">
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {CONTEXT_TIERS.map((tier) => {
                      const checked = (editor.contextLengths ?? DEFAULT_CONTEXT_LENGTHS).includes(tier.tokens);
                      return (
                        <button
                          key={tier.tokens}
                          type="button"
                          onClick={() => toggleTier(tier.tokens)}
                          className={`rounded-lg border px-2.5 py-1 font-mono text-xs transition-colors ${
                            checked
                              ? "border-accent bg-accent/12 font-medium text-accent-text"
                              : "border-line bg-surface/60 text-fg-muted hover:text-fg-strong"
                          }`}
                        >
                          {tier.label}
                        </button>
                      );
                    })}
                  </div>
                </Field>
              ) : null}


              <Field label="评测台显示">
                <div className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-xs dark:border-white/[0.06] dark:bg-ink">
                  <button
                    type="button"
                    onClick={() => setEditor({ ...editor, hidden: false })}
                    className={`rounded-md px-3 py-1.5 transition-colors ${
                      !editor.hidden
                        ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
                        : "text-fg-muted hover:text-fg-strong"
                    }`}
                  >
                    上架
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditor({ ...editor, hidden: true })}
                    className={`rounded-md px-3 py-1.5 transition-colors ${
                      editor.hidden
                        ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
                        : "text-fg-muted hover:text-fg-strong"
                    }`}
                  >
                    隐藏
                  </button>
                </div>
              </Field>
            </div>

            {editor.kind === "visual" && (
              <fieldset className="my-3">
                <legend className="mb-1.5 text-xs text-fg-muted">执行方式</legend>
                <div className="flex flex-wrap gap-5 text-sm text-fg">
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="case-execution-mode"
                      checked={!editor.autoSplit}
                      onChange={() => setEditor({ ...editor, autoSplit: undefined })}
                    />
                    一次执行
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="case-execution-mode"
                      checked={!!editor.autoSplit}
                      onChange={() => setEditor({ ...editor, autoSplit: true })}
                    />
                    规划执行
                  </label>
                </div>
              </fieldset>
            )}

            <Field label="简介">
              <input value={editor.description} onChange={(event) => setEditor({ ...editor, description: event.target.value })} placeholder="一句话说明这道题测什么" className={inputCls} />
            </Field>

            <div className="mt-4">
              <div className="mb-1.5 flex items-center justify-between text-xs text-fg-muted">
                <span>提示词 {editor.kind === "context-speed" ? "（使用 {{CONTEXT}} 插入动态上下文）" : ""}</span>
                <button type="button" className="text-accent-text hover:underline" onClick={() => setEditor({ ...editor, messages: [...editor.messages, { role: "user", content: "" }] })}>
                  + 添加消息
                </button>
              </div>
              <div className="space-y-2">
                {editor.messages.map((message, index) => {
                  const isMessageDragging = draggingMessageIndex === index;
                  const isMessageDragOver = dragOverMessageIndex === index && draggingMessageIndex !== index;
                  return (
                  <div
                    key={index}
                    onDragOver={(event) => {
                      if (messageDragIndexRef.current === null) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      if (dragOverMessageIndex !== index) setDragOverMessageIndex(index);
                    }}
                    onDragLeave={(event) => {
                      if (messageDragIndexRef.current === null) return;
                      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                      if (dragOverMessageIndex === index) setDragOverMessageIndex(null);
                    }}
                    onDrop={(event) => {
                      const from = messageDragIndexRef.current;
                      if (from === null) return;
                      event.preventDefault();
                      messageDragIndexRef.current = null;
                      moveEditorMessage(from, index);
                      setDraggingMessageIndex(null);
                      setDragOverMessageIndex(null);
                    }}
                    className={`flex gap-2 rounded-xl transition-all ${
                      isMessageDragOver ? "bg-accent/[0.06] ring-1 ring-accent/40" : ""
                    } ${isMessageDragging ? "opacity-40" : ""}`}
                  >
                    <button
                      ref={(element) => { messageHandleRefs.current[index] = element; }}
                      type="button"
                      draggable={editor.messages.length > 1}
                      aria-label={`拖动调整第 ${index + 1} 条消息顺序，也可使用方向键`}
                      title="拖动调整顺序，也可使用方向键"
                      onDragStart={(event) => {
                        messageDragIndexRef.current = index;
                        setDraggingMessageIndex(index);
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", String(index));
                      }}
                      onDragEnd={() => {
                        messageDragIndexRef.current = null;
                        setDraggingMessageIndex(null);
                        setDragOverMessageIndex(null);
                      }}
                      onKeyDown={(event) => {
                        const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
                        if (!direction) return;
                        event.preventDefault();
                        moveEditorMessage(index, index + direction, true);
                      }}
                      disabled={editor.messages.length <= 1}
                      className="mt-1 inline-flex h-7 w-4 shrink-0 touch-none items-center justify-center rounded text-fg-faint transition-colors hover:bg-surface hover:text-fg-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 active:cursor-grabbing disabled:cursor-default disabled:opacity-30 sm:cursor-grab"
                    >
                      <GripVertical size={14} />
                    </button>
                    <select
                      value={message.role}
                      onChange={(event) => {
                        const messages = [...editor.messages];
                        messages[index] = { ...message, role: event.target.value as TestCase["messages"][number]["role"] };
                        setEditor({ ...editor, messages });
                      }}
                      className="h-9 rounded-lg border border-line bg-surface/60 px-2 text-xs text-fg-strong dark:bg-ink"
                    >
                      <option value="system">system</option>
                      <option value="user">user</option>
                      <option value="assistant">assistant</option>
                    </select>
                    <textarea
                      value={message.content}
                      onChange={(event) => {
                        const messages = [...editor.messages];
                        messages[index] = { ...message, content: event.target.value };
                        setEditor({ ...editor, messages });
                      }}
                      placeholder="输入发给模型的提示词"
                      className={`${inputCls} min-h-28`}
                    />
                    {editor.messages.length > 1 && (
                      <button type="button" className="self-start p-2 text-fg-faint hover:text-rose-600 dark:hover:text-rose-300" onClick={() => setEditor({ ...editor, messages: editor.messages.filter((_, i) => i !== index) })}>
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  );
                })}
              </div>
            </div>

            {error && <p className="mt-3 text-sm text-rose-600 dark:text-rose-300">{error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setEditor(null)} className="rounded-lg px-3 py-1.5 text-sm text-fg-muted hover:text-fg-strong">取消</button>
              <button type="button" onClick={save} className="rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-accent-fg transition-colors hover:bg-accent-hover">保存</button>
            </div>
          </div>
        </div>
      )}

      {pendingBuiltinSave && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[2px] dark:bg-black/75">
          <div className="w-full max-w-md rounded-2xl border border-line bg-popover p-5 shadow-popover">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 dark:bg-amber-400/15 dark:text-amber-300">
                <AlertTriangle size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-semibold text-fg-strong">临时保存到内置用例？</h3>
                <p className="mt-1.5 text-sm leading-6 text-fg-muted">
                  「{pendingBuiltinSave.payload.title}」属于项目内置用例，允许临时修改，但后续项目更新时修改会被覆盖。建议另存为自建用例或复制该用例使用（用户自建用例不会被覆盖）。
                </p>
              </div>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={!!builtinSavingAction}
                onClick={() => setPendingBuiltinSave(null)}
                className="rounded-lg px-3 py-1.5 text-sm text-fg-muted transition-colors hover:text-fg-strong disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!!builtinSavingAction}
                onClick={() => void confirmPendingBuiltinSave()}
                className="rounded-lg border border-line px-3 py-1.5 text-sm text-fg transition-colors hover:border-fg-faint hover:text-fg-strong disabled:opacity-50"
              >
                {builtinSavingAction === "overwrite" ? "保存中…" : "仍要临时保存"}
              </button>
              <button
                type="button"
                disabled={!!builtinSavingAction}
                onClick={() => void savePendingAsCustom()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-sm font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
              >
                <CopyPlus size={14} />
                {builtinSavingAction === "copy" ? "另存中…" : "另存为自建用例"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CaseSourceBadge({ builtin, compact }: { builtin?: boolean; compact?: boolean }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-md border font-medium leading-none ${
        compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-1 text-[11px]"
      } ${
        builtin
          ? "border-sky-500/25 bg-sky-500/[0.08] text-sky-700 dark:border-cyan-400/25 dark:bg-cyan-400/12 dark:text-cyan-300"
          : "border-emerald-500/25 bg-emerald-500/[0.09] text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/12 dark:text-emerald-300"
      }`}
    >
      {builtin ? "内置用例" : "自建用例"}
    </span>
  );
}

const inputCls = "w-full rounded-lg border border-line bg-surface/60 px-3 py-2 text-sm text-fg-strong outline-none focus:border-accent/60 dark:bg-ink";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-3 block text-xs text-fg-muted">
      {label}
      <div className="mt-1">{children}</div>
    </label>
  );
}

function Filter({ active, children, onClick }: { active: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg px-2 py-1 text-xs transition-colors ${
        active
          ? "bg-accent/12 font-medium text-accent-text dark:bg-white/10 dark:text-white"
          : "text-fg-muted hover:bg-surface hover:text-fg-strong dark:hover:bg-white/[0.04]"
      }`}
    >
      {children}
    </button>
  );
}
