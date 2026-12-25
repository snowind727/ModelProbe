import type { ApiProtocol, DiscoveredModel, ModelConfigView, ProviderPreset, ReasoningLevel } from "@shared/types";
import { API_PROTOCOLS, INFERENCE_ENGINES, REASONING_LEVELS } from "@shared/constants";
import { mergeCatalogModels, normalizeProviderBaseUrl, detectLocalBaseUrl } from "@shared/modelCatalog";
import { AlertCircle, ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { ENGINE_ACTIVE_BORDER_CLASS, ENGINE_CLASS, EngineTag } from "../components/EngineTag";

const PROVIDER_PRESETS: Array<{ id: ProviderPreset; label: string }> = [
  { id: "custom", label: "自定义" },
  { id: "omlx", label: "oMLX" },
  { id: "strata", label: "Strata" },
];

function presetLabel(preset: ProviderPreset): string {
  return PROVIDER_PRESETS.find((item) => item.id === preset)?.label ?? preset;
}

interface Props {
  models: ModelConfigView[];
  active?: boolean;
  onChanged: () => Promise<void>;
}

interface Draft {
  id: string;
  creating: boolean;
  name: string;
  nameTouched?: boolean;
  preset: ProviderPreset;
  protocol: ApiProtocol | "";
  isLocal: boolean;
  isLocalManual?: boolean;
  baseUrl: string;
  apiKey: string;
  models: DiscoveredModel[];
}

const emptyDraft = (): Draft => ({
  id: "",
  creating: true,
  name: "",
  nameTouched: false,
  preset: "custom",
  protocol: "",
  isLocal: false,
  isLocalManual: false,
  baseUrl: "",
  apiKey: "",
  models: [],
});

function hasDraftContent(draft: Draft): boolean {
  return Boolean(
    draft.id.trim() ||
    draft.name.trim() ||
    draft.baseUrl.trim() ||
    draft.apiKey.trim() ||
    draft.protocol ||
    draft.models.length > 0
  );
}

function draftSnapshot(draft: Draft): string {
  return JSON.stringify({
    id: draft.id,
    name: draft.name,
    preset: draft.preset,
    protocol: draft.protocol,
    isLocal: draft.isLocal,
    baseUrl: draft.baseUrl,
    apiKey: draft.apiKey,
    models: draft.models,
  });
}

export function ModelsPage({ models, active = true, onChanged }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [baseline, setBaseline] = useState("");
  const [returnedWithUnsaved, setReturnedWithUnsaved] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<DiscoveredModel[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const savedModel = draft && !draft.creating ? models.find((model) => model.id === draft.id) : undefined;
  const addressChanged = !!(draft && savedModel && normalizeProviderBaseUrl(draft.baseUrl) !== normalizeProviderBaseUrl(savedModel.baseUrl));
  const canReuseApiKey = savedModel?.hasApiKey && !addressChanged;
  const isDirty = useMemo(() => !!draft && draftSnapshot(draft) !== baseline, [draft, baseline]);
  const showUnsaved = isDirty && !!draft && hasDraftContent(draft);
  const wasActiveRef = useRef(active);
  const activeRef = useRef(active);
  const showUnsavedRef = useRef(showUnsaved);
  activeRef.current = active;
  showUnsavedRef.current = showUnsaved;

  useEffect(() => {
    if (!wasActiveRef.current && active && showUnsavedRef.current) {
      setReturnedWithUnsaved(true);
    }
    wasActiveRef.current = active;
  }, [active]);

  useEffect(() => {
    if (!isDirty) setReturnedWithUnsaved(false);
  }, [isDirty]);

  useEffect(() => {
    function onVisibilityChange() {
      if (document.visibilityState === "visible" && activeRef.current && showUnsavedRef.current) {
        setReturnedWithUnsaved(true);
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  function openDraft(nextDraft: Draft) {
    setError("");
    setCatalog(null);
    setReturnedWithUnsaved(false);
    setBaseline(draftSnapshot(nextDraft));
    setDraft(nextDraft);
  }

  function closeDraft() {
    setDraft(null);
    setBaseline("");
    setCatalog(null);
    setReturnedWithUnsaved(false);
    setError("");
  }

  function edit(model: ModelConfigView) {
    openDraft({
      id: model.id,
      creating: false,
      name: model.name,
      nameTouched: true,
      preset: model.preset ?? "custom",
      protocol: model.protocol ?? "openai-completions",
      isLocal: model.isLocal,
      baseUrl: model.baseUrl,
      apiKey: "",
      models: model.models ?? [],
    });
  }

  async function fetchCatalog() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.discover({
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey || undefined,
        modelConfigId: draft.creating ? undefined : draft.id,
        preset: draft.preset,
      });
      setCatalog(result.models);
      setPicked(draft.models.map((item) => item.id).filter((id) => result.models.some((model) => model.id === id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "拉取失败");
    } finally {
      setBusy(false);
    }
  }

  function applyCatalog() {
    if (!catalog || !draft) return;
    const nextCatalog = draft.isLocal ? catalog : catalog.map(({ engine: _engine, ...rest }) => rest);
    setDraft({ ...draft, models: mergeCatalogModels(draft.models, nextCatalog, picked) });
    setCatalog(null);
  }

  async function save() {
    if (!draft) return;
    setError("");
    if (draft.creating && !/^[a-z][a-z0-9-]{0,48}$/.test(draft.id)) {
      setError("Provider ID 需要以小写字母开头，只能含小写字母、数字和短横线");
      return;
    }
    if (!draft.name.trim() || !draft.baseUrl.trim() || !draft.protocol) {
      setError("显示名称、API 地址和协议都不能为空");
      return;
    }
    if (draft.protocol === "gemini" && !draft.apiKey.trim() && !canReuseApiKey) {
      setError("Gemini API 必须填写 API 密钥");
      return;
    }
    try {
      const body = {
        id: draft.id,
        name: draft.name.trim(),
        preset: draft.preset,
        protocol: draft.protocol,
        isLocal: draft.isLocal,
        baseUrl: draft.baseUrl.trim(),
        apiKey: draft.apiKey,
        models: draft.isLocal ? draft.models : draft.models.map(({ engine: _engine, ...rest }) => rest),
      };
      if (draft.creating) await api.createModel(body);
      else await api.updateModel(draft.id, body);
      closeDraft();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (draft) {
    return (
      <div className="mx-auto max-w-2xl">
        <section className="rounded-2xl border border-line bg-panel p-5 shadow-card">
          <h2 className="text-lg font-semibold text-fg-strong">{draft.creating ? "添加模型提供商" : "编辑模型提供商"}</h2>
          {returnedWithUnsaved && showUnsaved && (
            <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/50 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-400/35 dark:bg-amber-400/10 dark:text-amber-200">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <AlertCircle size={14} className="shrink-0" />
                还有编辑内容未保存
              </span>
              <button
                type="button"
                onClick={() => void save()}
                className="rounded-md bg-amber-500/20 px-2.5 py-1 font-medium text-amber-900 transition-colors hover:bg-amber-500/30 dark:bg-amber-400/20 dark:text-amber-100 dark:hover:bg-amber-400/30"
              >
                立即保存
              </button>
            </div>
          )}
          <label className="mt-4 block text-sm text-fg">
            Provider ID
            <input
              value={draft.id}
              disabled={!draft.creating}
              onChange={(event) => {
                const nextId = event.target.value.trim();
                setDraft({
                  ...draft,
                  id: nextId,
                  ...(draft.creating && !draft.nameTouched ? { name: nextId } : {}),
                });
              }}
              placeholder="acme-gateway"
              className={inputCls}
            />
            <span className="mt-1 block text-xs text-fg-faint">以小写字母开头，用来标识这个提供商。</span>
          </label>
          <label className="mt-4 block text-sm text-fg">
            显示名称
            <input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value, nameTouched: true })} placeholder="显示名称" className={inputCls} />
          </label>
          <label className="mt-4 block text-sm text-fg">
            提供商类型
            <select className={inputCls} value={draft.preset} onChange={(event) => setDraft({ ...draft, preset: event.target.value as ProviderPreset })}>
              {PROVIDER_PRESETS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label className="mt-4 block text-sm text-fg">
            API 地址
            <input
              value={draft.baseUrl}
              onChange={(event) => {
                const nextUrl = event.target.value;
                setDraft({
                  ...draft,
                  baseUrl: nextUrl,
                  isLocal: draft.isLocalManual ? draft.isLocal : detectLocalBaseUrl(nextUrl),
                });
              }}
              placeholder={draft.protocol === "anthropic-messages" ? "https://gateway.example" : draft.protocol === "gemini" ? "https://gateway.example/v1beta" : "https://gateway.example/v1"}
              className={inputCls}
            />
          </label>
          <label className="mt-4 block text-sm text-fg">
            API 协议
            <select className={inputCls} value={draft.protocol} onChange={(event) => setDraft({ ...draft, protocol: event.target.value as ApiProtocol })}>
              <option value="">选择协议</option>
              {draft.protocol === "gemini" && <option value="gemini" hidden>Gemini API</option>}
              {API_PROTOCOLS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <label className="mt-4 block text-sm text-fg">
            API 密钥
            <input
              value={draft.apiKey}
              onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
              placeholder={canReuseApiKey ? "留空可继续使用已保存的密钥" : "输入 API 密钥"}
              className={inputCls}
            />
            {savedModel?.hasApiKey && addressChanged && (
              <span className="mt-1 block text-xs text-fg-muted">API 地址已变更，请填写新地址的 API 密钥。</span>
            )}
          </label>
          <div className="mt-4">
            <div className="inline-flex rounded-lg border border-line bg-surface/60 p-0.5 text-xs dark:bg-ink">
              <button
                type="button"
                onClick={() => setDraft({ ...draft, isLocal: true, isLocalManual: true })}
                className={`rounded-md px-3 py-1 transition-colors ${
                  draft.isLocal
                    ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/[0.12] dark:text-white dark:shadow-none"
                    : "text-fg-muted hover:text-fg-strong"
                }`}
              >
                本地
              </button>
              <button
                type="button"
                onClick={() => setDraft({ ...draft, isLocal: false, isLocalManual: true })}
                className={`rounded-md px-3 py-1 transition-colors ${
                  !draft.isLocal
                    ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/[0.12] dark:text-white dark:shadow-none"
                    : "text-fg-muted hover:text-fg-strong"
                }`}
              >
                云端
              </button>
            </div>
          </div>
          <div className="mt-5 flex items-center justify-between">
            <span className="text-sm text-fg">模型目录</span>
            <button type="button" onClick={() => void fetchCatalog()} disabled={busy || !draft.baseUrl} className="text-sm text-accent-text hover:underline disabled:opacity-40">
              {busy ? "获取中…" : "获取可用模型"}
            </button>
          </div>
          <div className="mt-2 space-y-3">
            {draft.models.map((item, index) => (
              <ModelFields
                key={item.id}
                model={item}
                protocol={draft.protocol}
                isLocal={draft.isLocal}
                onChange={(next) => setDraft({ ...draft, models: draft.models.map((row, at) => at === index ? next : row) })}
                onRemove={() => setDraft({ ...draft, models: draft.models.filter((row) => row.id !== item.id) })}
              />
            ))}
            {draft.models.length === 0 && <p className="text-xs text-fg-faint">还没有模型。获取列表后勾选要留下的。</p>}
          </div>
          {error && <p className="mt-3 text-sm text-rose-600 dark:text-rose-300">{error}</p>}
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            <div className="flex items-center gap-2">
              <button type="button" onClick={closeDraft} className="rounded-lg px-3 py-1.5 text-sm text-fg-muted hover:text-fg-strong">取消</button>
              <button type="button" onClick={() => void save()} className="rounded-lg bg-accent px-4 py-1.5 text-sm font-semibold text-accent-fg transition-colors hover:bg-accent-hover">保存</button>
            </div>
          </div>
        </section>
        {catalog && (
          <div className="fixed inset-0 z-30 flex items-start justify-center overflow-auto bg-slate-900/30 p-6 backdrop-blur-[2px] dark:bg-black/70">
            <div className="w-full max-w-lg rounded-2xl border border-line bg-popover p-5 shadow-popover">
              <h3 className="font-semibold text-fg-strong">获取可用模型</h3>
              <div className="mt-3 max-h-80 space-y-1 overflow-auto">
                {catalog.map((item) => (
                  <label key={item.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-fg hover:bg-surface dark:hover:bg-white/5">
                    <input type="checkbox" checked={picked.includes(item.id)} onChange={() => setPicked((prev) => prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id])} />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{item.name}</span>
                    {draft.isLocal && <EngineTag engine={item.engine} />}
                  </label>
                ))}
                {catalog.length === 0 && <p className="text-sm text-fg-faint">列表是空的</p>}
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" onClick={() => setCatalog(null)} className="rounded-lg px-3 py-1.5 text-sm text-fg-muted hover:text-fg-strong">关闭</button>
                <button type="button" disabled={!picked.length} onClick={applyCatalog} className="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-40">更新列表</button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h2 className="text-xl font-semibold text-fg-strong">模型</h2>
      <p className="mt-1 text-sm text-fg-muted">填入各提供商的 API 密钥即可使用其模型。</p>
      <div className="mt-4 space-y-3">
        {models.map((model) => (
          <article key={model.id} className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-panel px-4 py-3 shadow-card">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-fg-strong">{model.name}</span>
              <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-fg-muted dark:bg-white/5">{presetLabel(model.preset)}</span>
              <span className={`h-2 w-2 rounded-full ${model.baseUrl ? "bg-emerald-500 dark:bg-emerald-400" : "bg-rose-500 dark:bg-rose-400"}`} />
            </div>
            <div className="flex shrink-0 gap-2 text-sm">
              <button type="button" onClick={() => edit(model)} className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-1 text-fg transition-colors hover:border-fg-faint hover:text-fg-strong"><Pencil size={13} /> 编辑</button>
              <button
                type="button"
                onClick={async () => {
                  if (!window.confirm(`删除 ${model.name}？`)) return;
                  await api.deleteModel(model.id);
                  await onChanged();
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-rose-600 transition-colors hover:bg-rose-500/10 dark:text-rose-300"
              >
                <Trash2 size={13} /> 删除
              </button>
            </div>
          </article>
        ))}
        <button
          type="button"
          onClick={() => openDraft(emptyDraft())}
          className="flex w-full items-center justify-center gap-1 rounded-2xl border border-dashed border-line bg-panel/50 px-4 py-3 text-sm text-fg-muted transition-colors hover:border-accent/50 hover:text-accent-text"
        >
          <Plus size={15} /> 添加模型提供商
        </button>
      </div>
    </div>
  );
}

const inputCls = "mt-1 w-full rounded-lg border border-line bg-surface/60 px-3 py-2 text-sm text-fg-strong outline-none focus:border-accent/60 disabled:opacity-60 dark:bg-ink";

function ModelFields({ model, protocol, isLocal, onChange, onRemove }: { model: DiscoveredModel; protocol: ApiProtocol | ""; isLocal: boolean; onChange: (model: DiscoveredModel) => void; onRemove: () => void }) {
  const [open, setOpen] = useState(false);
  const levels = protocol === "gemini" ? REASONING_LEVELS.filter((level) => level !== "off" && level !== "xhigh" && level !== "max") : REASONING_LEVELS;
  const efforts = model.reasoningEfforts ?? [];
  function updateEffort(index: number, patch: Partial<ReasoningLevel>) {
    onChange({ ...model, reasoningEfforts: efforts.map((item, at) => at === index ? { ...item, ...patch } : item) });
  }
  return (
    <div className="rounded-xl border border-line bg-surface/50 p-2 dark:bg-black/20">
      <div className="flex items-end gap-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="mb-1 rounded-md p-1 text-fg-muted hover:bg-surface hover:text-fg-strong dark:hover:bg-white/5">
          <ChevronRight size={14} className={open ? "rotate-90" : ""} />
        </button>
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px] text-fg-muted">
          ID
          <input value={model.id} readOnly aria-label="模型 ID" className="min-w-0 rounded-lg border border-line bg-panel px-2 py-1.5 font-mono text-xs text-fg-strong dark:bg-ink" />
        </label>
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-[11px] text-fg-muted">
          名称
          <input value={model.name} aria-label="显示名称" onChange={(event) => onChange({ ...model, name: event.target.value })} className="min-w-0 rounded-lg border border-line bg-panel px-2 py-1.5 text-xs text-fg-strong dark:bg-ink" />
        </label>
        <button type="button" className="mb-1 rounded-md p-1 text-fg-faint hover:text-rose-600 dark:hover:text-rose-300" onClick={onRemove}><Trash2 size={14} /></button>
      </div>
      {open && <div className="mt-3 px-1">
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-xs text-fg-muted">上下文窗口
          <input type="number" min="1" step="1" value={model.contextWindow ?? ""} placeholder="模型默认值" onChange={(event) => onChange({ ...model, contextWindow: event.target.value ? Number(event.target.value) : undefined })} className={inputCls} />
        </label>
        <label className="text-xs text-fg-muted">最大输出 token 数
          <input type="number" min="1" step="1" value={model.maxTokens ?? ""} placeholder="模型默认值" onChange={(event) => onChange({ ...model, maxTokens: event.target.value ? Number(event.target.value) : undefined })} className={inputCls} />
        </label>
      </div>
      {protocol === "anthropic-messages" && (
        <p className="mt-1.5 text-xs text-fg-faint">Anthropic Messages 协议要求填写输出上限，也可在用例中设置。</p>
      )}
      {isLocal && (
        <>
          <div className="mt-3 text-xs text-fg-muted">引擎类型（仅展示）</div>
          <div role="group" aria-label="引擎类型（仅展示）" className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={!model.engine}
              onClick={() => onChange({ ...model, engine: undefined })}
              className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                !model.engine
                  ? "border-fg-faint bg-surface font-medium text-fg-strong dark:bg-white/[0.08]"
                  : "border-line bg-panel/60 text-fg-muted hover:border-fg-faint hover:text-fg-strong dark:bg-ink/60"
              }`}
            >
              不选
            </button>
            {INFERENCE_ENGINES.map((item) => {
              const active = model.engine === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange({ ...model, engine: active ? undefined : item.id })}
                  className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                    active
                      ? `${ENGINE_ACTIVE_BORDER_CLASS[item.id]} ${ENGINE_CLASS[item.id]} font-medium`
                      : "border-line bg-panel/60 text-fg-muted hover:border-fg-faint hover:text-fg-strong dark:bg-ink/60"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </>
      )}
      <div className="mt-3 text-xs text-fg-muted">输入类型</div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-fg">
        {(["text", "image"] as const).map((kind) => (
          <label key={kind} className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={(model.input ?? ["text"]).includes(kind)}
              onChange={(event) => {
                const current = new Set<"text" | "image">(model.input ?? ["text"]);
                if (event.target.checked) current.add(kind);
                else current.delete(kind);
                if (!current.size) current.add("text");
                onChange({ ...model, input: [...current] });
              }}
            />
            {kind === "text" ? "文本" : "图片"}
          </label>
        ))}
      </div>
      <label className="mt-3 inline-flex items-center gap-2 text-xs text-fg-muted">
        <span>推理等级</span>
        <input type="checkbox" className="h-4 w-4" checked={!!model.reasoningEnabled} onChange={(event) => onChange({
          ...model,
          reasoningEnabled: event.target.checked,
          reasoningEfforts: event.target.checked && !efforts.length
            ? levels.filter((level) => level !== "minimal" && level !== "max").map((level) => ({ level, apiValue: level === "off" ? "" : level }))
            : efforts,
        })} />
      </label>
      {model.reasoningEnabled && (
        <div className="mt-2 space-y-2">
          {efforts.map((effort, index) => (
            <div key={`${effort.level}-${index}`} className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <select value={effort.level} onChange={(event) => updateEffort(index, { level: event.target.value, apiValue: protocol === "gemini" ? event.target.value : effort.apiValue })} className={inputCls}>
                {levels.map((level) => <option key={level} value={level}>{level}</option>)}
              </select>
              <input value={effort.level === "off" ? "" : effort.apiValue} disabled={effort.level === "off" || protocol === "gemini"} placeholder={effort.level === "off" ? "关闭思考" : "API 参数值"} onChange={(event) => updateEffort(index, { apiValue: event.target.value })} className={inputCls} />
              <button type="button" className="text-xs text-fg-faint hover:text-rose-600 dark:hover:text-rose-300" onClick={() => onChange({ ...model, reasoningEfforts: efforts.filter((_, at) => at !== index) })}>删除</button>
            </div>
          ))}
          <button type="button" className="text-xs text-accent-text hover:underline" onClick={() => {
            const next = levels.find((level) => !efforts.some((item) => item.level === level)) ?? "high";
            onChange({ ...model, reasoningEfforts: [...efforts, { level: next, apiValue: next === "off" ? "" : next }] });
          }}>添加档位</button>
        </div>
      )}
      </div>}
    </div>
  );
}
