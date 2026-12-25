import { FILE_ACCEPT, fmtFileSize, readAttachments } from "../lib/attachments";
import { CASE_KIND_LABELS, CHAT_CASE_ID, CONTEXT_TIERS, DEFAULT_CONTEXT_LENGTH } from "@shared/constants";
import { asChatComparison } from "@shared/chat";
import { isOmlxProvider } from "@shared/modelCatalog";
import { arenaBudgetReducer, buildManualOverrideParams, buildStartOverrideParams, initialArenaBudgetState, resolveSceneThinkingBudgetRatio } from "@shared/thinkingBudget";
import { ChatPanel, type ChatSlot as Slot } from "../components/ChatPanel";
import type {
  CaseKind,
  DiscoveredModel,
  InferenceEngine,
  ModelConfigView,
  RunAttachment,
  RunRecord,
  RunRepeatCount,
  RunTarget,
  TestCase,
  VisualRenderMode,
  VisualRetryRequest,
} from "@shared/types";
import { Check, ChevronDown, Cpu, Eye, FileText, Flame, Play, Plus, Search, Square, Undo2, Upload, X } from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { api, streamRun } from "../api/client";
import { ContextSpeedBoard } from "../components/ContextSpeedBoard";
import { EngineTag } from "../components/EngineTag";
import { ModelRunCard } from "../components/ModelRunCard";
import { VisualRunCountSelect } from "../components/VisualRunCountSelect";
import { ThinkingBudgetSelect } from "../components/ThinkingBudgetSelect";
import { ReorderableCard } from "../components/ReorderableCard";
import type { CardRerunConfig, CardRerunSelection } from "../components/ModelCardHeader";
import { cellKey } from "../lib/format";
import { applyRunEvent as applyEvent, type RunCellView } from "@shared/runEvents";
import { buildRunCardViews, type AttemptSelection } from "@shared/metricsHighlight";
import { visualHistory } from "@shared/visualHistory";
import { runTargetKey } from "@shared/runTargets";
import { mergeVisualCells, visualModelGroups } from "@shared/visualGroups";

export type CellView = RunCellView;

function makeUid(): string {
  return `card-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function targetKey(providerId: string, modelId: string, effort: string): string {
  return `${providerId}::${modelId}${effort ? `::${effort}` : ""}`;
}

function effortLabel(effort: string): string {
  if (!effort) return "默认";
  if (effort === "off") return "关闭思考";
  return effort;
}

interface CaseToneStyle {
  label: string;
  tag: string;
  selected: string;
}

function caseToneStyle(item: TestCase): CaseToneStyle {
  if (item.kind === "context-speed") {
    return {
      label: "测速",
      tag: "bg-sky-500/[0.11] text-sky-700 dark:bg-cyan-400/15 dark:text-cyan-300",
      selected: "border-sky-500/50 bg-sky-500/[0.09] font-medium text-sky-700 dark:border-cyan-400/50 dark:bg-cyan-400/[0.12] dark:text-cyan-50",
    };
  }
  if (item.kind === "visual") {
    if (item.renderMode === "html") {
      return {
        label: "HTML",
        tag: "bg-amber-500/[0.13] text-amber-700 dark:bg-amber-400/15 dark:text-amber-300",
        selected: "border-amber-500/50 bg-amber-500/10 font-medium text-amber-700 dark:border-amber-400/45 dark:bg-amber-400/[0.12] dark:text-amber-50",
      };
    }
    if (item.renderMode === "3d") {
      return {
        label: "3D",
        tag: "bg-rose-500/10 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300",
        selected: "border-rose-500/45 bg-rose-500/[0.08] font-medium text-rose-700 dark:border-rose-400/45 dark:bg-rose-400/[0.13] dark:text-rose-50",
      };
    }
    return {
      label: item.renderMode?.toUpperCase() || "画面",
      tag: "bg-violet-500/[0.11] text-violet-700 dark:bg-violet-400/[0.16] dark:text-violet-300",
      selected: "border-violet-500/50 bg-violet-500/[0.09] font-medium text-violet-700 dark:border-violet-400/50 dark:bg-violet-400/[0.14] dark:text-violet-50",
    };
  }
  return {
    label: "文本",
    tag: "bg-emerald-500/[0.12] text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
    selected: "border-emerald-500/50 bg-emerald-500/[0.09] font-medium text-emerald-700 dark:border-emerald-400/45 dark:bg-emerald-400/[0.12] dark:text-emerald-50",
  };
}

interface Props {
  models: ModelConfigView[];
  cases: TestCase[];
  focusCaseId: string | null;
  replay: RunRecord | null;
  onFocusConsumed: () => void;
  onReplayConsumed: () => void;
  onOpenModels: () => void;
}

function blankCell(caseId: string, model: { id: string; name: string }, contextLength?: number): CellView {
  return {
    caseId,
    contextLength,
    modelId: model.id,
    modelName: model.name,
    status: "pending",
    thinkingText: "",
    answerText: "",
    rawContent: "",
  };
}


export function ArenaPage({ models, cases, focusCaseId, replay, onFocusConsumed, onReplayConsumed, onOpenModels }: Props) {
  const [budgetState, dispatchBudget] = useReducer(arenaBudgetReducer, initialArenaBudgetState);
  const { selectedCaseId, pendingRatio: thinkingBudgetRatio, runRatio: runThinkingBudgetRatio } = budgetState;
  const [contextSource, setContextSource] = useState<"length" | "document">("length");
  const [selectedLengths, setSelectedLengths] = useState<number[]>([DEFAULT_CONTEXT_LENGTH]);
  const [lengthMenuOpen, setLengthMenuOpen] = useState(false);
  const [attachments, setAttachments] = useState<RunAttachment[]>([]);
  const [previewPrompt, setPreviewPrompt] = useState(false);

  const chatting = selectedCaseId === CHAT_CASE_ID;
  const [arenaSlots, setArenaSlots] = useState<Slot[]>([]);
  const [chatSlots, setChatSlots] = useState<Slot[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [chatReplay, setChatReplay] = useState<RunRecord | null>(null);
  const slots = chatting ? chatSlots : arenaSlots;
  const setSlots = chatting ? setChatSlots : setArenaSlots;
  const [modelPicker, setModelPicker] = useState<{ open: boolean; replaceUid?: string }>({ open: false });
  const [modelQuery, setModelQuery] = useState("");
  const [effortMenuUid, setEffortMenuUid] = useState<string | null>(null);

  const [executionMode, setExecutionMode] = useState<"parallel" | "sequential" | "manual">("sequential");
  const [attemptSelections, setAttemptSelections] = useState<Record<string, AttemptSelection | undefined>>({});
  const [expandedCardKeys, setExpandedCardKeys] = useState<string[]>([]);
  const [modeTouched, setModeTouched] = useState(false);
  const [warmup, setWarmup] = useState(true);
  const [repeatCount, setRepeatCount] = useState<1 | 3>(1);
  const [visualRepeatCount, setVisualRepeatCount] = useState<RunRepeatCount>(1);

  const [runMeta, setRunMeta] = useState<{
    runId?: string;
    caseId: string;
    title: string;
    kind: CaseKind;
    renderMode?: VisualRenderMode;
    lengths: number[];
    attachments?: RunAttachment[];
    attachmentNames?: string[];
    modelIds: string[];
    executionMode: "parallel" | "sequential" | "manual";
    repeatCount: RunRepeatCount;
    targetsByModelId: Record<string, RunTarget>;
  } | null>(null);
  const [cells, setCells] = useState<CellView[]>([]);
  const [cardOrder, setCardOrder] = useState<string[]>([]);
  const [hiddenCardIds, setHiddenCardIds] = useState<string[]>([]);
  const [locals, setLocals] = useState<Record<string, boolean>>({});
  const [engines, setEngines] = useState<Record<string, InferenceEngine | undefined>>({});
  const [running, setRunning] = useState(false);
  const [runningModelId, setRunningModelId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const modelAreaRef = useRef<HTMLDivElement>(null);
  const lengthMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const visibleCases = useMemo(() => cases.filter((item) => !item.hidden), [cases]);
  const displayCases = useMemo(() => {
    if (!selectedCaseId) return visibleCases;
    if (visibleCases.some((item) => item.id === selectedCaseId)) return visibleCases;
    const current = cases.find((item) => item.id === selectedCaseId);
    return current ? [...visibleCases, current] : visibleCases;
  }, [cases, visibleCases, selectedCaseId]);

  // 默认选中第一个已上架的用例
  useEffect(() => {
    const pool = visibleCases.length ? visibleCases : cases;
    if (!pool.length) {
      dispatchBudget({ type: "select-case", caseId: "" });
      return;
    }
    if (!selectedCaseId || !cases.some((item) => item.id === selectedCaseId)) {
      const first = pool[0];
      dispatchBudget({ type: "select-case", caseId: first.id });
      if (first.kind === "context-speed") {
        setSelectedLengths([DEFAULT_CONTEXT_LENGTH]);
      }
    }
  }, [cases, visibleCases, selectedCaseId]);

  useEffect(() => {
    function onDocClick(event: MouseEvent) {
      const target = event.target as Node;
      if (modelAreaRef.current && !modelAreaRef.current.contains(target)) {
        setModelPicker({ open: false });
        setEffortMenuUid(null);
      }
      if (lengthMenuRef.current && !lengthMenuRef.current.contains(target)) {
        setLengthMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setModelPicker({ open: false });
        setEffortMenuUid(null);
        setLengthMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    setModelPicker({ open: false });
    setEffortMenuUid(null);
    setModelQuery("");
  }, [selectedCaseId]);

  useEffect(() => {
    if (!focusCaseId) return;
    const found = cases.find((item) => item.id === focusCaseId);
    dispatchBudget({ type: "select-case", caseId: focusCaseId });
    if (found?.kind === "context-speed") {
      setSelectedLengths([DEFAULT_CONTEXT_LENGTH]);
    }
    onFocusConsumed();
  }, [focusCaseId, cases, onFocusConsumed]);

  useEffect(() => {
    if (!replay) return;
    setAttemptSelections({});
    if (replay.chatSeed) {
      const comparison = asChatComparison(replay);
      const targets = comparison.request.targets ?? [];
      setChatSlots((comparison.chatCardOrder ?? []).flatMap(uid => {
        const target = targets.find(item => item.cardId === uid);
        return target ? [{ uid, providerId: target.providerId, modelId: target.modelId, effort: target.reasoningEffort ?? "" }] : [];
      }));
      setExecutionMode(comparison.request.executionMode);
      setWarmup(comparison.request.warmup);
      setModeTouched(true);
      setChatReplay(comparison);
      dispatchBudget({ type: "select-case", caseId: CHAT_CASE_ID });
      setPreviewPrompt(false);
      onReplayConsumed();
      return;
    }
    const firstCase = replay.cases[0];
    if (firstCase) {
      dispatchBudget({
        type: "replay",
        caseId: firstCase.id,
        caseKind: firstCase.kind,
        ratio: firstCase.kind === "visual" ? replay.request.overrideParams?.thinkingBudgetRatio : undefined,
      });
      const lengths =
        firstCase.contextLengths ??
        [...new Set(replay.results.map((r) => r.contextLength).filter((n): n is number => typeof n === "number"))].sort((a, b) => a - b);
      if (firstCase.kind === "context-speed") {
        if (firstCase.attachmentNames?.length) {
          setContextSource("document");
        } else {
          setContextSource("length");
          if (lengths.length) setSelectedLengths(lengths);
        }
      }
      const targetsByModelId: Record<string, RunTarget> = {};
      for (const target of replay.request.targets ?? []) {
        const key = runTargetKey(target);
        targetsByModelId[key] = target;
      }
      setRunMeta({
        runId: replay.id,
        caseId: firstCase.id,
        title: firstCase.title,
        kind: firstCase.kind,
        renderMode: firstCase.renderMode,
        lengths,
        attachmentNames: firstCase.attachmentNames,
        modelIds: replay.models.map((item) => item.id),
        executionMode: replay.request.executionMode,
        repeatCount: firstCase.kind === "context-speed" || firstCase.kind === "visual" ? replay.request.repeatCount : 1,
        targetsByModelId,
      });
    }
    setCells(replay.results);
    const replaySlots = new Map<string, Slot>();
    for (const target of replay.request.targets ?? []) {
      const key = targetKey(target.providerId, target.modelId, target.reasoningEffort ?? "");
      if (replaySlots.has(key)) continue;
      replaySlots.set(key, {
        uid: key,
        providerId: target.providerId,
        modelId: target.modelId,
        effort: target.reasoningEffort ?? "",
      });
    }
    setArenaSlots([...replaySlots.values()]);
    setCardOrder(replay.models.map((item) => item.id));
    setHiddenCardIds(visualModelGroups(replay.models.map((item) => item.id), replay.request.targets ?? [], firstCase?.kind === "visual")
      .slice(4).flatMap((group) => group.modelIds));
    setExecutionMode(replay.request.executionMode);
    setModeTouched(true);
    setWarmup(replay.request.warmup);
    if (firstCase?.kind === "context-speed") setRepeatCount(replay.request.repeatCount === 3 ? 3 : 1);
    if (firstCase?.kind === "visual") setVisualRepeatCount(replay.request.repeatCount);
    setLocals(Object.fromEntries(replay.models.map((item) => [item.id, item.isLocal])));
    setEngines(Object.fromEntries(replay.models.map((item) => [item.id, item.engine])));
    onReplayConsumed();
  }, [replay, onReplayConsumed]);

  useEffect(() => {
    if (modeTouched) return;
    const localCount = slots.filter((slot) => models.find((model) => model.id === slot.providerId)?.isLocal).length;
    if (localCount >= 2) setExecutionMode("sequential");
  }, [slots, models, modeTouched]);

  const activeCase = useMemo(
    () => cases.find((item) => item.id === selectedCaseId) ?? null,
    [cases, selectedCaseId],
  );
  const omlxSlotInfo = useMemo(() => {
    const omlxTargets = slots.filter((slot) => {
      const provider = models.find((model) => model.id === slot.providerId);
      return provider ? isOmlxProvider(provider) : false;
    });
    const missingMaxTokens = omlxTargets.some((slot) => {
      if (slot.effort === "off") return false;
      const provider = models.find((model) => model.id === slot.providerId);
      const option = provider?.models?.find((item) => item.id === slot.modelId);
      const effectiveMaxTokens = activeCase?.maxTokens ?? option?.maxTokens ?? provider?.defaultParams?.maxTokens;
      return effectiveMaxTokens == null;
    });
    return { hasOmlx: omlxTargets.length > 0, missingMaxTokens };
  }, [slots, models, activeCase]);

  const totalAvailableModels = useMemo(
    () => models.reduce((sum, provider) => sum + (provider.models?.length ?? 0), 0),
    [models],
  );

  const filteredProviders = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    return models
      .map((provider) => {
        const list = (provider.models ?? []).filter((item) => {
          if (!q) return true;
          return `${provider.name} ${item.name} ${item.id}`.toLowerCase().includes(q);
        });
        return { provider, list };
      })
      .filter((group) => group.list.length > 0);
  }, [models, modelQuery]);

  const orderedModelIds = useMemo(() => {
    if (!runMeta) return [];
    return [...cardOrder.filter((id) => runMeta.modelIds.includes(id)), ...runMeta.modelIds.filter((id) => !cardOrder.includes(id))];
  }, [cardOrder, runMeta]);
  const modelGroups = useMemo(() => !runMeta ? [] : visualModelGroups(
    runMeta.modelIds, Object.values(runMeta.targetsByModelId), runMeta.kind === "visual",
  ), [runMeta]);
  const orderedGroups = useMemo(() => [...modelGroups].sort((a, b) =>
    Math.min(...a.modelIds.map((id) => orderedModelIds.indexOf(id))) - Math.min(...b.modelIds.map((id) => orderedModelIds.indexOf(id))),
  ), [modelGroups, orderedModelIds]);
  const visibleGroups = useMemo(() => orderedGroups.filter((group) => group.modelIds.some((id) => !hiddenCardIds.includes(id))), [orderedGroups, hiddenCardIds]);
  const hiddenGroups = orderedGroups.filter((group) => !visibleGroups.includes(group));
  const visibleModelIds = visibleGroups.map((group) => group.id);
  const viewCells = useMemo(() => !runMeta ? [] : visibleGroups.flatMap((group) => {
    const members = cells.filter((cell) => cell.caseId === runMeta.caseId && group.modelIds.includes(cell.modelId));
    const merged = runMeta.kind === "visual" ? mergeVisualCells(members, group.id) : undefined;
    return merged ? [merged] : members;
  }), [cells, runMeta, visibleGroups]);

  function swapCards(source: string, target: string) {
    const next = [...orderedGroups];
    const from = next.findIndex((group) => group.id === source);
    const to = next.findIndex((group) => group.id === target);
    if (from < 0 || to < 0) return;
    [next[from], next[to]] = [next[to], next[from]];
    setCardOrder(next.flatMap((group) => group.modelIds));
  }

  function selectCardAttempt(modelId: string, selection?: AttemptSelection) {
    setAttemptSelections((prev) => prev[modelId] === selection ? prev : { ...prev, [modelId]: selection });
  }

  function removeCard(modelId: string) {
    const group = modelGroups.find((item) => item.id === modelId);
    selectCardAttempt(modelId);
    if (group) setHiddenCardIds((previous) => [...new Set([...previous, ...group.modelIds])]);
  }

  function stopCard(modelId: string) {
    const group = modelGroups.find((item) => item.id === modelId);
    for (const id of group?.modelIds ?? [modelId]) {
      if (cells.some((cell) => cell.modelId === id && ["pending", "warming_up", "running"].includes(cell.status))) void stopModel(id);
    }
  }

  function restoreCards() {
    const restored = hiddenGroups.slice(0, Math.max(0, 4 - visibleModelIds.length)).flatMap((group) => group.modelIds);
    setHiddenCardIds((previous) => previous.filter((id) => !restored.includes(id)));
  }

  const cardRerunConfigs = useMemo(() => {
    const configs: Record<string, CardRerunConfig | undefined> = {};
    if (!runMeta) return configs;
    for (const [id, target] of Object.entries(runMeta.targetsByModelId)) {
      configs[id] = {
        current: {
          providerId: target.providerId,
          modelId: target.modelId,
          effort: target.reasoningEffort ?? "",
        },
        providers: models,
        occupiedKeys: target.cardId ? [] : runMeta.modelIds.filter((otherId) => otherId !== id),
        repeatable: runMeta.kind !== "text",
      };
    }
    return configs;
  }, [runMeta, models]);

  const done = viewCells.filter((cell) => cell.status === "completed" || cell.status === "error" || cell.status === "aborted").length;
  const progress = viewCells.length ? Math.round((done / viewCells.length) * 100) : 0;

  const runCards = useMemo(() => runMeta?.kind === "context-speed" ? []
    : buildRunCardViews(viewCells, locals, attemptSelections), [runMeta?.kind, viewCells, locals, attemptSelections]);

  function findOption(providerId: string, modelId: string): { provider?: ModelConfigView; option?: DiscoveredModel } {
    const provider = models.find((item) => item.id === providerId);
    const option = provider?.models?.find((item) => item.id === modelId);
    return { provider, option };
  }

  function selectCase(item: TestCase) {
    dispatchBudget({ type: "select-case", caseId: item.id });
    setPreviewPrompt(false);
    setError("");
    if (item.kind === "context-speed") {
      setSelectedLengths([DEFAULT_CONTEXT_LENGTH]);
    }
  }

  function toggleLength(tokens: number) {
    setSelectedLengths((prev) => {
      if (prev.includes(tokens)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== tokens);
      }
      return [...prev, tokens].sort((a, b) => a - b);
    });
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) return;
    try {
      const loaded = await readAttachments(files);
      setAttachments((prev) => {
        const next = [...prev];
        for (const item of loaded) {
          const idx = next.findIndex((existing) => existing.name === item.name && existing.size === item.size);
          if (idx >= 0) next[idx] = item;
          else next.push(item);
        }
        return next;
      });
      setContextSource("document");
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取文件失败");
    }
  }

  function pickModel(providerId: string, option: DiscoveredModel) {
    const efforts = option.reasoningEnabled === false ? [] : option.reasoningEfforts ?? [];
    const usedEfforts = new Set(
      slots
        .filter((item) => item.uid !== modelPicker.replaceUid && item.providerId === providerId && item.modelId === option.id)
        .map((item) => item.effort),
    );
    let initialEffort = "";
    if (usedEfforts.has("") && efforts.length > 0) {
      initialEffort = efforts.find((item) => !usedEfforts.has(item.level))?.level ?? efforts[0].level;
    }

    if (modelPicker.replaceUid) {
      const replacement = makeUid();
      setSlots((prev) =>
        prev.map((item) =>
          item.uid === modelPicker.replaceUid
            ? { uid: chatting && (item.providerId !== providerId || item.modelId !== option.id) ? replacement : item.uid,
                providerId, modelId: option.id, effort: initialEffort }
            : item,
        ),
      );
    } else if (slots.length < 4) {
      setSlots((prev) => [...prev, { uid: makeUid(), providerId, modelId: option.id, effort: initialEffort }]);
    }
    setModelPicker({ open: false });
    setModelQuery("");
    setError("");
  }

  async function start() {
    if (!activeCase) {
      setError("请先选择测试项");
      return;
    }
    const targets: RunTarget[] = [];
    const keys: string[] = [];
    const seenKeys = new Set<string>();
    const nextLocals: Record<string, boolean> = {};
    const nextEngines: Record<string, InferenceEngine | undefined> = {};
    for (const slot of slots) {
      const { provider, option } = findOption(slot.providerId, slot.modelId);
      if (!provider) continue;
      const key = targetKey(slot.providerId, slot.modelId, slot.effort);
      if (seenKeys.has(key)) {
        setError("有重复的模型与思考档位，请调整或移除重复项");
        return;
      }
      seenKeys.add(key);
      const label = `${provider.name} · ${option?.name ?? slot.modelId}${slot.effort ? ` · ${slot.effort}` : ""}`;
      keys.push(key);
      nextLocals[key] = provider.isLocal;
      nextEngines[key] = option?.engine;
      targets.push({
        providerId: slot.providerId,
        modelId: slot.modelId,
        reasoningEffort: slot.effort || undefined,
        label,
      });
    }
    if (!targets.length) {
      setError("请先选择模型");
      return;
    }
    if (activeCase.kind === "context-speed" && contextSource === "document" && attachments.length === 0) {
      setError("请先上传要测试的文档");
      return;
    }

    const hasDocs = activeCase.kind === "context-speed" && contextSource === "document" && attachments.length > 0;
    const effectiveRepeatCount = activeCase.kind === "visual" ? visualRepeatCount : activeCase.kind === "context-speed" ? repeatCount : 1;
    const effectiveThinkingBudgetRatio = resolveSceneThinkingBudgetRatio({
      caseKind: activeCase.kind,
      sceneHasOmlx: omlxSlotInfo.hasOmlx,
      selectedRatio: thinkingBudgetRatio,
    });
    dispatchBudget({ type: "start-run", caseKind: activeCase.kind, sceneHasOmlx: omlxSlotInfo.hasOmlx });
    const runLengths = activeCase.kind === "context-speed" && !hasDocs ? [...selectedLengths] : [];
    const runAttachments = hasDocs ? [...attachments] : undefined;
    const attachmentNames = hasDocs ? attachments.map((item) => item.name) : undefined;
    const initial: CellView[] = [];
    const targetsByModelId: Record<string, RunTarget> = {};
    for (const target of targets) {
      const id = targetKey(target.providerId, target.modelId, target.reasoningEffort ?? "");
      targetsByModelId[id] = target;
    }
    if (activeCase.kind === "context-speed" && !hasDocs) {
      for (const length of runLengths) {
        for (const target of targets) {
          const id = targetKey(target.providerId, target.modelId, target.reasoningEffort ?? "");
          initial.push(blankCell(activeCase.id, { id, name: target.label ?? target.modelId }, length));
        }
      }
    } else {
      for (const target of targets) {
        const id = targetKey(target.providerId, target.modelId, target.reasoningEffort ?? "");
        initial.push(blankCell(activeCase.id, { id, name: target.label ?? target.modelId }));
      }
    }

    setLocals(nextLocals);
    setEngines(nextEngines);
    setRunMeta({
      caseId: activeCase.id,
      title: activeCase.title,
      kind: activeCase.kind,
      renderMode: activeCase.renderMode,
      lengths: runLengths,
      attachments: runAttachments,
      attachmentNames,
      modelIds: keys,
      executionMode,
      repeatCount: effectiveRepeatCount,
      targetsByModelId,
    });
    setAttemptSelections({});
    setCells(initial);
    setCardOrder(keys);
    setHiddenCardIds([]);
    setError("");

    // 手动模式：只生成待运行的卡片或列，由用户手动逐个点击「运行」
    if (executionMode === "manual") return;

    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamRun(
        {
          caseIds: [activeCase.id],
          targets,
          contextLengths: activeCase.kind === "context-speed" && !hasDocs ? runLengths : undefined,
          attachments: runAttachments,
          executionMode,
          warmup,
          repeatCount: effectiveRepeatCount,
          overrideParams: buildStartOverrideParams(activeCase.kind, effectiveThinkingBudgetRatio),
        },
        controller.signal,
        (event) => {
          if (event.type === "hello") {
            activeRunIdRef.current = event.runId;
            setRunMeta((prev) => (prev ? { ...prev, runId: event.runId } : prev));
          }
          if (event.type === "done") {
            setRunMeta((prev) => (prev ? { ...prev, runId: event.runId } : prev));
          }
          if (event.type === "fatal") setError(event.message);
          setCells((prev) => applyEvent(prev, event));
        },
      );
    } catch (err) {
      if ((err as { name?: string }).name !== "AbortError") setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
      activeRunIdRef.current = null;
      abortRef.current = null;
    }
  }

  async function addCard(sourceId: string, selection: CardRerunSelection) {
    if (!runMeta || running || abortRef.current || visibleModelIds.length >= 4) return;
    const source = runMeta.targetsByModelId[sourceId];
    if (!source) return;
    const { provider, option } = findOption(selection.providerId, selection.modelId);
    const target: RunTarget = {
      cardId: makeUid(),
      providerId: selection.providerId,
      modelId: selection.modelId,
      reasoningEffort: selection.effort || undefined,
      label: `${provider?.name ?? selection.providerId} · ${option?.name ?? selection.modelId}${selection.effort ? ` · ${selection.effort}` : ""}`,
    };
    await runSingleModel(runTargetKey(target), selection, target);
  }

  async function runSingleModel(modelId: string, selection?: CardRerunSelection, addedTarget?: RunTarget, visualRetry?: VisualRetryRequest) {
    if (!runMeta || running || abortRef.current) return;
    if (runMeta.attachmentNames?.length && !runMeta.attachments?.length) {
      setError("历史记录未保存原文档，请重新上传文档后再测");
      return;
    }
    const originalTarget = addedTarget ?? runMeta.targetsByModelId[modelId];
    if (!originalTarget) {
      setError("该记录缺少运行配置，请重新点击「开始评测」");
      return;
    }
    const nextProviderId = selection?.providerId ?? originalTarget.providerId;
    const nextRawModelId = selection?.modelId ?? originalTarget.modelId;
    const nextEffort = selection ? selection.effort : (originalTarget.reasoningEffort ?? "");
    const modelChanged = nextProviderId !== originalTarget.providerId || nextRawModelId !== originalTarget.modelId;
    const { provider, option } = findOption(nextProviderId, nextRawModelId);
    if (nextEffort && (modelChanged || nextEffort !== (originalTarget.reasoningEffort ?? ""))) {
      const allowedEfforts = option?.reasoningEnabled === false ? [] : (option?.reasoningEfforts ?? []);
      if (!allowedEfforts.some((level) => level.level === nextEffort)) {
        setError("该模型未配置这个思考档位，请先在模型管理中设置");
        return;
      }
    }
    const nextModelId = originalTarget.cardId ?? targetKey(nextProviderId, nextRawModelId, nextEffort);
    if (nextModelId !== modelId && runMeta.modelIds.includes(nextModelId)) {
      setError("已有相同模型和思考档位的卡片，请选择其他模型或档位");
      return;
    }
    let label: string;
    if (modelChanged) {
      label = `${provider?.name ?? nextProviderId} · ${option?.name ?? nextRawModelId}${nextEffort ? ` · ${nextEffort}` : ""}`;
    } else {
      label = originalTarget.label ?? cells.find((cell) => cell.modelId === modelId)?.modelName ?? originalTarget.modelId;
      if (selection !== undefined && nextEffort !== (originalTarget.reasoningEffort ?? "")) {
        const suffix = originalTarget.reasoningEffort ? ` · ${originalTarget.reasoningEffort}` : "";
        if (suffix && label.endsWith(suffix)) label = label.slice(0, -suffix.length);
        if (nextEffort) label += ` · ${nextEffort}`;
      }
    }
    const target: RunTarget = {
      cardId: originalTarget.cardId,
      providerId: nextProviderId,
      modelId: nextRawModelId,
      reasoningEffort: nextEffort || undefined,
      label,
    };
    const modelCells = viewCells.filter((item) => item.caseId === runMeta.caseId && item.modelId === modelId);
    const isInitialRun = !addedTarget && modelCells.length > 0 && modelCells.every((item) => item.status === "pending");
    // New cards run once; reruns use their own count instead of the batch setting.
    const effectiveRepeatCount = visualRetry || addedTarget || runMeta.kind === "text" ? 1
      : selection?.repeatCount ?? (isInitialRun
        ? runMeta.kind === "visual" ? visualRepeatCount : repeatCount
        : 1);
    const nextModelIds = addedTarget ? [...runMeta.modelIds, nextModelId] : runMeta.modelIds.map((id) => (id === modelId ? nextModelId : id));
    const nextTargetsByModelId = { ...runMeta.targetsByModelId };
    delete nextTargetsByModelId[modelId];
    nextTargetsByModelId[nextModelId] = target;
    const nextSceneHasOmlx = Object.values(nextTargetsByModelId).some((item) => {
      const itemProvider = models.find((model) => model.id === item.providerId);
      return itemProvider ? isOmlxProvider(itemProvider) : false;
    });
    // 思考预算属于整场评测配置：仅当前场次包含 oMLX 时生效，并沿用该场次快照而非设置区当前选择。
    const effectiveThinkingBudgetRatio = resolveSceneThinkingBudgetRatio({
      caseKind: runMeta.kind,
      sceneHasOmlx: nextSceneHasOmlx,
      selectedRatio: runThinkingBudgetRatio,
    });
    dispatchBudget({ type: "manual-run", caseKind: runMeta.kind, sceneHasOmlx: nextSceneHasOmlx });
    const overrideParams = buildManualOverrideParams(runMeta.kind, effectiveThinkingBudgetRatio);
    const boardTargets = nextModelIds
      .map((id) => nextTargetsByModelId[id])
      .filter((item): item is RunTarget => Boolean(item));
    const mergeRunId = runMeta.runId;
    setError("");
    setRunMeta((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        modelIds: nextModelIds,
        repeatCount: effectiveRepeatCount,
        targetsByModelId: nextTargetsByModelId,
      };
    });
    setCardOrder((previous) => addedTarget ? [...orderedModelIds, nextModelId] : previous.map((id) => id === modelId ? nextModelId : id));
    setHiddenCardIds((previous) => previous.map((id) => id === modelId ? nextModelId : id));
    if (addedTarget || nextModelId !== modelId || modelChanged) {
      setLocals((prev) => {
        const next = { ...prev, [nextModelId]: provider ? provider.isLocal : prev[modelId] };
        if (nextModelId !== modelId) delete next[modelId];
        return next;
      });
      setEngines((prev) => {
        const next = { ...prev, [nextModelId]: modelChanged ? option?.engine : (option?.engine ?? prev[modelId]) };
        if (nextModelId !== modelId) delete next[modelId];
        return next;
      });
    }
    const prepareCells = () => {
      if (!addedTarget) selectCardAttempt(modelId);
      setCells((prev) => {
        if (addedTarget) return [...prev, blankCell(runMeta.caseId, { id: nextModelId, name: label })];
        return prev.map((cell) =>
          cell.caseId === runMeta.caseId && cell.modelId === modelId
            ? {
                ...blankCell(cell.caseId, { id: nextModelId, name: label }, cell.contextLength),
                ...(runMeta.kind === "visual" ? { visualAttempts: visualHistory(cell) } : {}),
              }
            : cell,
        );
      });
    };
    if (!visualRetry) prepareCells();
    setRunning(true);
    setRunningModelId(nextModelId);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await streamRun(
        {
          caseIds: [runMeta.caseId],
          targets: [target],
          boardTargets: boardTargets.length > 1 ? boardTargets : undefined,
          mergeRunId,
          replaceModelId: modelId,
          contextLengths: runMeta.kind === "context-speed" && runMeta.lengths.length > 0 ? runMeta.lengths : undefined,
          attachments: runMeta.attachments,
          executionMode: "manual",
          warmup,
          repeatCount: effectiveRepeatCount,
          overrideParams,
          visualRetry,
        },
        controller.signal,
        (event) => {
          if (event.type === "hello") {
            if (visualRetry) prepareCells();
            activeRunIdRef.current = event.runId;
            if (!mergeRunId) {
              setRunMeta((prev) => (prev ? { ...prev, runId: event.runId } : prev));
            }
          }
          if (event.type === "done") {
            setRunMeta((prev) => (prev ? { ...prev, runId: event.runId } : prev));
          }
          if (event.type === "fatal") setError(event.message);
          setCells((prev) => applyEvent(prev, event));
        },
      );
    } catch (err) {
      const aborted = (err as { name?: string }).name === "AbortError";
      const message = err instanceof Error ? err.message : String(err);
      if (!aborted) setError(message);
      if (!visualRetry || activeRunIdRef.current) {
        setCells((prev) => prev.map((cell) =>
          cell.caseId === runMeta.caseId && cell.modelId === nextModelId && ["pending", "warming_up", "running"].includes(cell.status)
            ? { ...cell, status: aborted ? "aborted" : "error", errorMessage: aborted ? undefined : message }
            : cell,
        ));
      }
    } finally {
      setRunning(false);
      setRunningModelId(null);
      activeRunIdRef.current = null;
      abortRef.current = null;
    }
  }

  async function stopModel(modelId: string) {
    const runId = activeRunIdRef.current;
    if (runId) {
      try {
        await api.stopRunModel(runId, modelId);
        return;
      } catch {
        /* 兜底直接中断连接 */
      }
    }
    abortRef.current?.abort();
  }

  function stop() {
    const runId = activeRunIdRef.current;
    if (runId && runMeta?.modelIds.length) {
      void Promise.all(runMeta.modelIds.map((id) => api.stopRunModel(runId, id).catch(() => undefined)));
      return;
    }
    abortRef.current?.abort();
  }

  const shotTitle = runMeta?.title || "评测对比";

  return (
    <div className="space-y-5">
      {/* 一体化评测控制台：测试项标签 + 模型槽位 + 运行控制 */}
      <section className="rounded-2xl border border-line bg-panel shadow-card dark:border-white/[0.08] dark:bg-panel/85">
        {/* 第一行：测试项 + 查看题面 */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/80 px-4 py-3.5 dark:border-white/[0.06]">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {displayCases.map((item) => {
              const selected = item.id === selectedCaseId;
              const tone = caseToneStyle(item);
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.description || item.title}
                  onClick={() => selectCase(item)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-sm transition-colors ${
                    selected
                      ? tone.selected
                      : "border-line bg-surface/60 text-fg hover:border-fg-faint hover:text-fg-strong dark:border-white/[0.08] dark:bg-ink/70"
                  }`}
                >
                  <span>{item.title}</span>
                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${tone.tag}`}>
                    {tone.label}
                  </span>
                </button>
              );
            })}
          </div>
          {activeCase && !chatting && (
            <button
              type="button"
              onClick={() => setPreviewPrompt((v) => !v)}
              className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong"
            >
              <Eye size={13} />
              <span>{previewPrompt ? "收起题面" : "查看题面"}</span>
            </button>
          )}
        </div>

        {previewPrompt && activeCase && !chatting && (
          <div className="border-b border-line/80 bg-surface/50 px-5 py-3.5 text-xs leading-6 text-fg dark:border-white/[0.06] dark:bg-ink/50">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="font-semibold text-fg-strong">
                {CASE_KIND_LABELS[activeCase.kind]} · {activeCase.title}
              </span>
              <button
                type="button"
                aria-label="收起题面"
                onClick={() => setPreviewPrompt(false)}
                className="rounded-md p-1 text-fg-faint transition-colors hover:bg-surface hover:text-fg-strong"
              >
                <X size={13} />
              </button>
            </div>
            {activeCase.messages.map((message, index) => (
              <div key={index} className={index > 0 ? "mt-2.5 border-t border-line pt-2.5 dark:border-white/[0.06]" : ""}>
                {(activeCase.messages.length > 1 || message.role !== "user") && (
                  <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-fg-faint">{message.role}</div>
                )}
                <div className="whitespace-pre-wrap">{message.content}</div>
              </div>
            ))}
          </div>
        )}

        {/* 第二行：模型槽位 */}
        <fieldset disabled={chatting && chatBusy} className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3 disabled:opacity-70">
            <div ref={modelAreaRef} className="relative flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 pr-1 text-xs font-medium text-fg-muted">
                <Cpu size={13} className="text-fg-faint" />
                <span>模型</span>
              </span>

              {slots.map((slot) => {
                const { provider, option } = findOption(slot.providerId, slot.modelId);
                const efforts = option?.reasoningEnabled === false ? [] : option?.reasoningEfforts ?? [];
                const effortOpen = effortMenuUid === slot.uid;
                return (
                  <div
                    key={slot.uid}
                    className="relative inline-flex max-w-full items-center gap-1.5 rounded-xl border border-line bg-surface/75 py-1.5 pl-3 pr-1.5 text-sm transition-colors hover:border-fg-faint dark:border-white/[0.09] dark:bg-ink/90"
                  >
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${provider?.isLocal ? "bg-emerald-500 dark:bg-emerald-400" : "bg-accent"}`} />
                    <button
                      type="button"
                      title="点击切换模型"
                      onClick={() => {
                        setEffortMenuUid(null);
                        setModelPicker({ open: true, replaceUid: slot.uid });
                      }}
                      className="flex min-w-0 items-baseline gap-1.5 text-left"
                    >
                      <span className="shrink-0 text-xs text-fg-faint">{provider?.name ?? slot.providerId}</span>
                      <span className="max-w-[260px] truncate font-medium text-fg-strong">{option?.name ?? slot.modelId}</span>
                    </button>

                    {efforts.length > 0 && (
                      <div className="relative ml-0.5">
                        <button
                          type="button"
                          title="思考档位"
                          onClick={() => {
                            setModelPicker({ open: false });
                            setEffortMenuUid((prev) => (prev === slot.uid ? null : slot.uid));
                          }}
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                            slot.effort && slot.effort !== "off"
                              ? "bg-accent/12 text-accent-text hover:bg-accent/20"
                              : "bg-panel text-fg-muted hover:text-fg-strong dark:bg-white/[0.06] dark:hover:bg-white/[0.1]"
                          }`}
                        >
                          <span>{effortLabel(slot.effort)}</span>
                          <ChevronDown size={11} />
                        </button>
                        {effortOpen && (
                          <div className="absolute right-0 top-full z-30 mt-2 w-32 rounded-xl border border-line bg-popover p-1 shadow-popover">
                            {[{ level: "", label: "默认" }, ...efforts.map((item) => ({ level: item.level, label: effortLabel(item.level) }))].map((opt) => (
                              <button
                                key={opt.level || "default"}
                                type="button"
                                onClick={() => {
                                  setSlots((prev) => prev.map((item) => (item.uid === slot.uid ? { ...item, effort: opt.level } : item)));
                                  setEffortMenuUid(null);
                                }}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                                  slot.effort === opt.level
                                    ? "bg-accent/10 font-medium text-accent-text dark:bg-white/[0.08] dark:text-white"
                                    : "text-fg hover:bg-surface dark:hover:bg-white/[0.05]"
                                }`}
                              >
                                <span>{opt.label}</span>
                                {slot.effort === opt.level && <Check size={12} className="text-accent" />}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      aria-label="移除模型"
                      onClick={() => setSlots((prev) => prev.filter((item) => item.uid !== slot.uid))}
                      className="ml-0.5 rounded-md p-1 text-fg-faint transition-colors hover:bg-surface hover:text-fg-strong dark:hover:bg-white/[0.06]"
                    >
                      <X size={13} />
                    </button>
                  </div>
                );
              })}

              {models.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenModels}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-line px-3.5 py-1.5 text-xs text-fg-muted transition-colors hover:border-accent/50 hover:text-accent-text"
                >
                  <Plus size={13} /> 去配置模型提供商
                </button>
              ) : slots.length < 4 ? (
                <div className="relative flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEffortMenuUid(null);
                      setModelPicker((prev) => (prev.open && !prev.replaceUid ? { open: false } : { open: true }));
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-line px-3.5 py-1.5 text-xs font-medium text-fg-muted transition-colors hover:border-accent/50 hover:bg-accent/[0.05] hover:text-accent-text"
                  >
                    <Plus size={13} />
                    {slots.length === 0 ? "选择模型" : "添加对比"}
                  </button>
                  {slots.length === 0 && <span className="text-xs text-fg-faint">最多 4 个</span>}
                </div>
              ) : null}

              {modelPicker.open && (
                <div className="absolute left-0 top-full z-30 mt-2 w-[340px] max-w-[calc(100vw-3rem)] rounded-xl border border-line bg-popover p-2 shadow-popover">
                  {totalAvailableModels > 6 && (
                    <div className="relative mb-2">
                      <Search size={13} className="pointer-events-none absolute left-2.5 top-2 text-fg-faint" />
                      <input
                        autoFocus
                        value={modelQuery}
                        onChange={(event) => setModelQuery(event.target.value)}
                        placeholder="搜索模型或提供商"
                        className="w-full rounded-lg border border-line bg-surface/60 py-1.5 pl-8 pr-2.5 text-xs text-fg-strong outline-none focus:border-accent/60 dark:bg-ink"
                      />
                    </div>
                  )}
                  <div className="max-h-72 space-y-2 overflow-auto">
                    {filteredProviders.map(({ provider, list }) => (
                      <div key={provider.id}>
                        <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium text-fg-faint">
                          <span className={`h-1.5 w-1.5 rounded-full ${provider.isLocal ? "bg-emerald-500 dark:bg-emerald-400" : "bg-accent"}`} />
                          <span>{provider.name}</span>
                        </div>
                        <div className="space-y-0.5">
                          {list.map((item) => {
                            const already = slots.some((s) => s.providerId === provider.id && s.modelId === item.id);
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => pickModel(provider.id, item)}
                                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-fg transition-colors hover:bg-surface dark:hover:bg-white/[0.06]"
                              >
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <span className="truncate font-mono">{item.name}</span>
                                  <EngineTag engine={item.engine} />
                                </span>
                                {already && <span className="shrink-0 text-[10px] text-fg-faint">已选</span>}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                    {filteredProviders.length === 0 && (
                      <div className="px-3 py-6 text-center text-xs text-fg-faint">
                        {totalAvailableModels === 0 ? (
                          <button type="button" onClick={onOpenModels} className="text-accent-text hover:underline">
                            还没有可用模型，去模型配置获取列表
                          </button>
                        ) : (
                          "没有匹配的模型"
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </fieldset>

          {/* 运行设置与主操作按钮 */}
          <fieldset disabled={chatting && chatBusy} className={`flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-line/80 bg-surface/45 px-4 py-3 dark:border-white/[0.06] dark:bg-white/[0.02] ${running && !chatting ? "" : "rounded-b-2xl"}`}>
            <div className="relative flex min-w-0 flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                role="switch"
                aria-checked={warmup}
                title="正式计时前先预热一次，剔除冷启动影响"
                onClick={() => setWarmup((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 transition-colors ${
                  warmup
                    ? "border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100/70 dark:border-amber-400/20 dark:bg-amber-400/[0.08] dark:text-amber-200/80 dark:hover:bg-amber-400/[0.12]"
                    : "border-line bg-panel text-fg-muted hover:border-fg-faint hover:text-fg-strong dark:border-white/[0.06] dark:bg-ink/80"
                }`}
              >
                <Flame size={12} className={warmup ? "text-amber-500 dark:text-amber-300/80" : "text-fg-faint"} />
                <span>预热</span>
              </button>

              <ExecutionModes chat={chatting} value={executionMode} onChange={mode => { setModeTouched(true); setExecutionMode(mode); }} />

              {activeCase?.kind === "visual" && (
                <>
                  <VisualRunCountSelect
                    value={visualRepeatCount}
                    onChange={setVisualRepeatCount}
                    disabled={running}
                  />
                  {omlxSlotInfo.hasOmlx && (
                    <ThinkingBudgetSelect
                      value={thinkingBudgetRatio}
                      onChange={(ratio) => dispatchBudget({ type: "change-pending", ratio })}
                      disabled={running}
                      usesDefaultMaxTokens={omlxSlotInfo.missingMaxTokens}
                    />
                  )}
                </>
              )}

              {activeCase?.kind === "context-speed" && (
                <>
                  <div className="inline-flex rounded-lg border border-line bg-surface p-0.5 dark:border-white/[0.06] dark:bg-ink/80">
                    <button
                      type="button"
                      onClick={() => setRepeatCount(1)}
                      className={`rounded-md px-2.5 py-1 transition-colors ${
                        repeatCount === 1
                          ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
                          : "text-fg-muted hover:text-fg-strong"
                      }`}
                    >
                      1 次
                    </button>
                    <button
                      type="button"
                      title="连跑 3 次取速度均值"
                      onClick={() => setRepeatCount(3)}
                      className={`rounded-md px-2.5 py-1 transition-colors ${
                        repeatCount === 3
                          ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
                          : "text-fg-muted hover:text-fg-strong"
                      }`}
                    >
                      3 次均值
                    </button>
                  </div>

                  <div className="inline-flex max-w-full flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-xs dark:border-white/[0.06] dark:bg-ink/80">
                      <button
                        type="button"
                        onClick={() => { setContextSource("length"); setError(""); }}
                        className={`rounded-md px-2.5 py-1 transition-colors ${
                          contextSource === "length"
                            ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
                            : "text-fg-muted hover:text-fg-strong"
                        }`}
                      >
                        按长度
                      </button>
                      <button
                        type="button"
                        onClick={() => { setContextSource("document"); setError(""); }}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors ${
                          contextSource === "document"
                            ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
                            : "text-fg-muted hover:text-fg-strong"
                        }`}
                      >
                        <span>上传文档</span>
                        {attachments.length > 0 && (
                          <span className="rounded bg-accent/15 px-1 font-mono text-[10px] text-accent-text dark:text-cyan-200">
                            {attachments.length}
                          </span>
                        )}
                      </button>
                    </div>

                    {contextSource === "length" ? (
                      <div ref={lengthMenuRef} className="sm:relative">
                        <button
                          type="button"
                          aria-haspopup="listbox"
                          aria-expanded={lengthMenuOpen}
                          title="可多选档位 · 自动生成对应长度上下文，输出 200～500 字总结分析"
                          onClick={() => setLengthMenuOpen((v) => !v)}
                          className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface/75 py-1.5 pl-3 pr-2.5 font-mono text-xs font-medium text-fg-strong transition-colors hover:border-fg-faint focus:border-accent/60 dark:border-white/[0.08] dark:bg-ink/80"
                        >
                          <span>
                            {selectedLengths.length <= 3
                              ? selectedLengths
                                  .map((len) => CONTEXT_TIERS.find((t) => t.tokens === len)?.label ?? `${Math.round(len / 1024)}K`)
                                  .join(" / ")
                              : `已选 ${selectedLengths.length} 档`}
                          </span>
                          <ChevronDown
                            size={13}
                            className={`text-fg-faint transition-transform ${lengthMenuOpen ? "rotate-180" : ""}`}
                          />
                        </button>
                        {lengthMenuOpen && (
                          <div className="absolute left-0 top-full z-30 mt-2 w-64 max-w-full rounded-xl border border-line bg-popover p-2.5 shadow-popover sm:left-auto sm:right-0 sm:max-w-none">
                            <div className="grid grid-cols-3 gap-1.5">
                              {CONTEXT_TIERS.map((tier) => {
                                const checked = selectedLengths.includes(tier.tokens);
                                return (
                                  <button
                                    key={tier.tokens}
                                    type="button"
                                    onClick={() => toggleLength(tier.tokens)}
                                    className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 font-mono text-xs transition-colors ${
                                      checked
                                        ? "border-accent/60 bg-accent/12 font-medium text-accent-text dark:text-cyan-100"
                                        : "border-line bg-surface/50 text-fg-muted hover:border-fg-faint hover:text-fg-strong dark:border-white/[0.06] dark:bg-ink/70"
                                    }`}
                                  >
                                    {checked && <Check size={11} strokeWidth={2.5} className="text-accent" />}
                                    <span>{tier.label}</span>
                                  </button>
                                );
                              })}
                            </div>
                            <div className="mt-2.5 flex items-center justify-between border-t border-line pt-2 text-[11px] dark:border-white/[0.06]">
                              <span className="text-fg-faint">可多选（已选 {selectedLengths.length} 档）</span>
                              <button
                                type="button"
                                onClick={() => setSelectedLengths([DEFAULT_CONTEXT_LENGTH])}
                                className="text-accent-text hover:underline"
                              >
                                重置 2K
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        <input
                          ref={fileInputRef}
                          type="file"
                          multiple
                          accept={FILE_ACCEPT}
                          className="hidden"
                          onChange={(event) => void handleFileChange(event)}
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                            attachments.length === 0
                              ? "border-dashed border-accent/60 bg-accent/[0.05] text-accent-text hover:bg-accent/10"
                              : "border-line bg-panel text-fg hover:border-accent/50 hover:text-accent-text dark:border-white/[0.08] dark:bg-ink/80"
                          }`}
                        >
                          <Upload size={12} />
                          <span>{attachments.length === 0 ? "选择文档" : "继续添加"}</span>
                        </button>
                        {attachments.map((file, idx) => (
                          <span
                            key={`${file.name}-${file.size}-${idx}`}
                            className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-accent/35 bg-accent/10 py-1 pl-2.5 pr-1.5 text-xs text-accent-text dark:text-cyan-100"
                          >
                            <FileText size={12} className="shrink-0 text-accent" />
                            <span className="truncate" title={file.name}>{file.name}</span>
                            <span className="shrink-0 font-mono text-[10px] opacity-75">{fmtFileSize(file.size)}</span>
                            <button
                              type="button"
                              aria-label="移除文档"
                              onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                              className="rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}
                      </>
                    )}
                  </div>
                </>
              )}
            </div>

            {!chatting && <div className="flex items-center gap-3">
              {error && <span className="text-xs text-rose-600 dark:text-rose-300">{error}</span>}
              {running ? (
                <button
                  type="button"
                  onClick={stop}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500 px-4 py-2 text-[13px] font-medium text-white shadow-sm transition-colors hover:bg-rose-400"
                >
                  <Square size={12} /> 停止
                </button>
              ) : (
                <button
                  type="button"
                  onClick={start}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-[13px] font-semibold text-accent-fg shadow-sm transition-colors hover:bg-accent-hover"
                >
                  <Play size={13} /> 开始评测
                </button>
              )}
            </div>}
          </fieldset>

          {!chatting && running && (
            <div className="h-0.5 overflow-hidden rounded-b-2xl bg-surface dark:bg-white/[0.04]">
              <div className="h-full bg-accent transition-all duration-300" style={{ width: `${Math.max(progress, 4)}%` }} />
            </div>
          )}
      </section>

      <ChatPanel active={chatting} slots={chatSlots} setSlots={setChatSlots} models={models}
        mode={executionMode} warmup={warmup} replay={chatReplay} onBusyChange={setChatBusy}
        onAdd={selection => {
          const uid = makeUid();
          setChatSlots(prev => prev.length < 4 ? [...prev, { uid, ...selection }] : prev);
        }} />

      {chatting ? null : !runMeta || viewCells.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line bg-panel/40 px-6 py-20 text-center">
          <p className="text-sm text-fg-faint">{runMeta && hiddenCardIds.length ? "当前卡片已临时删除，历史记录仍然保留" : "选好测试项与模型，点击「开始评测」即可同屏对比"}</p>
          {runMeta && hiddenGroups.length > 0 && <button type="button" onClick={restoreCards}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel px-3 py-2 text-xs text-fg-muted transition-colors hover:text-fg-strong">
            <Undo2 size={13} />恢复卡片
          </button>}
        </div>
      ) : (
        <div className="space-y-4 rounded-2xl bg-ink p-1">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
            <div className="text-xs font-medium text-fg-muted">{shotTitle}</div>
            <div className="flex flex-wrap items-center gap-3">
            {hiddenGroups.length > 0 && <button type="button" onClick={restoreCards} disabled={visibleModelIds.length >= 4}
              title={visibleModelIds.length >= 4 ? "最多同时展示 4 张卡片" : "恢复临时删除的卡片"}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-fg-muted transition-colors hover:bg-surface hover:text-fg-strong disabled:opacity-40">
              <Undo2 size={12} />恢复卡片（{hiddenGroups.length}）
            </button>}
            <span className="shrink-0 text-[11px] tabular-nums text-fg-faint">
              {runMeta.executionMode === "manual" ? "手动" : runMeta.executionMode === "sequential" ? "串行" : "并发"}
              {warmup ? " · 预热" : ""}
              {runMeta.kind === "context-speed" && runMeta.repeatCount > 1 ? ` · ${runMeta.repeatCount} 次均值` : ""}
              {runMeta.kind === "visual" && runMeta.repeatCount > 1 ? ` · 连跑 ${runMeta.repeatCount} 次` : ""}
              {runMeta.kind === "visual" && runThinkingBudgetRatio != null ? ` · 思考上限 ${Math.round(runThinkingBudgetRatio * 100)}%` : ""}
            </span>
            </div>
          </div>

          {runMeta.kind === "context-speed" ? (
            <ContextSpeedBoard
              cells={viewCells}
              lengths={runMeta.lengths}
              attachmentNames={runMeta.attachmentNames}
              modelIds={runMeta.modelIds}
              locals={locals}
              engines={engines}
              rerunConfigs={cardRerunConfigs}
              manual={runMeta.executionMode === "manual"}
              running={running}
              runningModelId={runningModelId}
              onRunModel={
                runMeta.attachmentNames?.length && !runMeta.attachments?.length
                  ? undefined
                  : (id, selection) => void runSingleModel(id, selection)
              }
              onStopModel={(id) => void stopModel(id)}
            />
          ) : (
            <div
              className={`grid gap-4 ${
                visibleModelIds.length <= 1
                  ? "grid-cols-1"
                  : visibleModelIds.length === 3
                    ? "grid-cols-1 xl:grid-cols-3"
                    : "grid-cols-1 xl:grid-cols-2"
              }`}
            >
              {runCards.map((view) => {
                const { cell } = view;
                const key = cellKey(cell.caseId, cell.modelId, cell.contextLength);
                return (
                <ReorderableCard key={key} id={cell.modelId} ids={visibleModelIds} onSwap={swapCards}>
                {(handle) => (
                <ModelRunCard
                  view={view}
                  onSelectAttempt={(id) => selectCardAttempt(cell.modelId, id === null ? undefined : { scope: view.selectionScope, id })}
                  comparisonCells={viewCells}
                  isLocal={locals[cell.modelId]}
                  engine={engines[cell.modelId]}
                  rerunConfig={cardRerunConfigs[cell.modelId]}
                  compact={visibleModelIds.length > 1}
                  renderMode={runMeta.renderMode}
                  backgroundSuspended={expandedCardKeys.length > 0}
                  onExpandedChange={(isOpen) => setExpandedCardKeys((prev) => {
                    const has = prev.includes(key);
                    if (isOpen === has) return prev;
                    return isOpen ? [...prev, key] : prev.filter((item) => item !== key);
                  })}
                  onRun={
                    !(runMeta.attachmentNames?.length && !runMeta.attachments?.length)
                      ? (selection) => void runSingleModel(cell.modelId, selection)
                      : undefined
                  }
                  onStop={() => stopCard(cell.modelId)}
                  onRetry={runMeta.kind === "visual" && runMeta.runId && runMeta.targetsByModelId[cell.modelId]
                    ? (request) => void runSingleModel(cell.modelId, undefined, undefined, request) : undefined}
                  runDisabled={running}
                  onAdd={cardRerunConfigs[cell.modelId] ? (selection) => void addCard(cell.modelId, selection) : undefined}
                  onRemove={() => removeCard(cell.modelId)}
                  addDisabled={running || visibleModelIds.length >= 4}
                  dragHandle={handle}
                />
                )}
                </ReorderableCard>
                );
              })}
            </div>
          )}

          <div className="pt-1 text-center text-[11px] tracking-wide text-fg-faint">ModelProbe</div>
        </div>
      )}
    </div>
  );
}

type ExecutionMode = RunRecord["request"]["executionMode"];

function ExecutionModes({ value, onChange, chat }: { value: ExecutionMode; onChange: (mode: ExecutionMode) => void; chat?: boolean }) {
  const options = [
    ["sequential", "串行", "按卡片顺序依次运行，避免多个本地模型互抢显存"],
    ["manual", "手动", chat ? "先将问题分发到卡片，再逐张点击运行" : "开始评测后在各模型卡片上逐个点击运行"],
    ["parallel", "并发", "并行运行，同时向所有模型发送请求"],
  ] as const;
  return (
    <div role="group" aria-label="运行方式" className="inline-flex shrink-0 rounded-lg border border-line bg-surface p-0.5 text-xs dark:border-white/[0.06] dark:bg-ink/80">
      {options.map(([mode, label, title]) => (
        <button key={mode} type="button" title={title} aria-pressed={value === mode} onClick={() => onChange(mode)}
          className={`rounded-md px-2.5 py-1 transition-colors ${value === mode
            ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/10 dark:text-white dark:shadow-none"
            : "text-fg-muted hover:text-fg-strong"}`}>
          {label}
        </button>
      ))}
    </div>
  );
}
