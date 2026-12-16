import { ATTACHMENT_PROMPT, CHAT_CASE_ID } from "@shared/constants";
import type { CaseModelRunResult, ModelConfigView, RunRecord, RunTarget } from "@shared/types";
import { Brain, ChevronDown, MessageCircle, Paperclip, Plus, Square } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { needsChatConfirmation } from "@shared/chat";
import { ChatTurnRequest } from "../lib/chatRequest";
import { fmtMs } from "../lib/format";
import { readAttachments } from "../lib/attachments";
import { QuestionInput, emptyQuestion, hasQuestion, type Question } from "./QuestionInput";
import { ChatMetrics } from "./ChatMetrics";
import { ModelCardHeader, type CardRerunSelection } from "./ModelCardHeader";
import { ReorderableCard } from "./ReorderableCard";

export interface ChatSlot {
  uid: string;
  providerId: string;
  modelId: string;
  effort: string;
}

interface Props {
  active: boolean;
  slots: ChatSlot[];
  setSlots: Dispatch<SetStateAction<ChatSlot[]>>;
  models: ModelConfigView[];
  replay: RunRecord | null;
  warmup: boolean;
  mode: RunRecord["request"]["executionMode"];
  onAdd: (selection: CardRerunSelection) => void;
  onBusyChange: (busy: boolean) => void;
}

type Turn = Pick<CaseModelRunResult, "chatPrompt" | "chatEndpointFingerprint" | "chatAttachmentNames" | "modelName" | "thinkingText" | "answerText" | "metrics"> & {
  liveTtftMs?: number;
  queued?: boolean;
  warming?: boolean;
};
interface Conversation {
  turns: Turn[];
  slot?: ChatSlot;
  pending?: Turn;
  draft: Question;
  staged?: Question;
  error?: string;
}
const empty: Conversation = { turns: [], draft: emptyQuestion };

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return "chat-" + Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

const ChatTurn = memo(function ChatTurn({ turn, pending, previous, isLocal }: {
  turn: Turn; pending: boolean; previous: boolean; isLocal?: boolean;
}) {
  return (
    <div className="space-y-3">
      <div className="ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-md bg-accent/10 px-3 py-2 text-sm leading-6 text-fg-strong">
        {turn.chatAttachmentNames?.map((name, index) => (
          <div key={index} className="mb-1 flex items-center gap-1 text-xs text-fg-muted">
            <Paperclip size={12} className="shrink-0" /><span className="truncate" title={name}>{name}</span>
          </div>
        ))}
        {turn.chatPrompt}
      </div>
      {turn.thinkingText && (
        <details className="group overflow-hidden rounded-xl border border-line/80 border-l-2 border-l-amber-400/75 bg-surface/60 dark:bg-black/25">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs text-fg-muted hover:text-fg-strong [&::-webkit-details-marker]:hidden">
            <Brain size={13} className="text-amber-500 dark:text-amber-300" />
            <span>思考过程</span>
            <span className="text-[11px] tabular-nums text-fg-faint">
              {turn.metrics?.thinkingMs != null && fmtMs(turn.metrics.thinkingMs)}
              {!!turn.metrics?.thinkingTokens && ` · ${turn.metrics.thinkingTokens} tok`}
            </span>
            <ChevronDown size={14} className="ml-auto -rotate-90 transition-transform group-open:rotate-0" />
          </summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words border-t border-line/60 p-3 text-xs leading-6 text-fg-muted">{turn.thinkingText}</pre>
        </details>
      )}
      {turn.answerText ? (
        <div className="md-body overflow-x-auto">
          <ReactMarkdown remarkPlugins={[remarkGfm]} disallowedElements={["img"]}>{turn.answerText}</ReactMarkdown>
        </div>
      ) : pending && <div className="animate-pulse text-sm text-fg-muted">{turn.queued ? "排队中…" : turn.warming ? "正在预热…" : turn.thinkingText ? "正在思考…" : "正在回复…"}</div>}
      {previous && turn.metrics && <ChatMetrics previous metrics={turn.metrics} isLocal={isLocal} />}
    </div>
  );
});

function Transcript({ chat, label, isLocal }: { chat: Conversation; label: string; isLocal?: boolean }) {
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const turns = chat.pending ? [...chat.turns, chat.pending] : chat.turns;
  useLayoutEffect(() => {
    const area = transcript.current;
    if (area && follow.current) area.scrollTop = area.scrollHeight;
  }, [chat.turns, chat.pending, chat.error]);
  return (
    <div className="relative min-h-40 flex-1">
    <div ref={transcript} role="log" aria-label={label + " 问答记录"} className="absolute inset-0 overflow-y-auto px-4"
      onScroll={event => {
        const area = event.currentTarget;
        follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 60;
      }}>
      {chat.turns.length || chat.pending ? (
        <div className="mx-auto max-w-3xl space-y-5 py-4">
          {turns.map((turn, index) => <ChatTurn key={index} turn={turn} isLocal={isLocal}
            pending={turn === chat.pending} previous={index < turns.length - 1} />)}
        </div>
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-fg-faint">
          <MessageCircle size={22} />等待提问
        </div>
      )}
    </div>
    </div>
  );
}

export function ChatPanel({ active, slots, setSlots, models, replay, mode, warmup, onAdd, onBusyChange }: Props) {
  const [chats, setChats] = useState<Record<string, Conversation>>({});
  const [question, setQuestion] = useState(emptyQuestion);
  const [comparisonId, setComparisonId] = useState(newId);
  const session = useRef<string | undefined>(undefined);
  const requests = useRef(new Map<string, ChatTurnRequest>());
  const busy = Object.values(chats).some(chat => !!chat.pending);

  function openBoard(record?: RunRecord) {
    requests.current.forEach(controller => controller.abort());
    requests.current.clear();
    session.current = record?.id;
    setComparisonId(newId());
    const next: Record<string, Conversation> = {};
    for (const target of record?.request.targets ?? []) {
      if (!target.cardId) continue;
      const slot = { uid: target.cardId, providerId: target.providerId, modelId: target.modelId, effort: target.reasoningEffort ?? "" };
      next[target.cardId] = { ...empty, turns: [], slot };
    }
    for (const result of record?.results ?? []) {
      const chat = next[result.modelId] ??= { turns: [], draft: emptyQuestion };
      chat.turns.push(result);
    }
    setChats(next);
    setQuestion(emptyQuestion);
  }

  useEffect(() => { if (replay) openBoard(replay); }, [replay]);
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  useEffect(() => {
    const controllers = requests.current;
    return () => controllers.forEach(controller => controller.abort());
  }, []);

  if (!active) return null;
  const ids = slots.map(slot => slot.uid);
  const removed = Object.values(chats).filter(chat => chat.slot && !ids.includes(chat.slot.uid) && chat.turns.length);
  const restore = removed.length > 0 && (
    <details className="text-xs text-fg-muted">
      <summary className="cursor-pointer hover:text-fg-strong">已移除的卡片（{removed.length}）</summary>
      <div className="mt-2 flex flex-wrap gap-2">
        {removed.map(chat => (
          <button type="button" key={chat.slot!.uid} disabled={busy || slots.length >= 4}
            className="rounded-lg border border-line bg-panel px-3 py-2 hover:text-accent-text disabled:opacity-50"
            onClick={() => setSlots([...slots, chat.slot!])}>
            恢复 {chat.turns.at(-1)?.modelName} · {chat.turns.length} 轮
          </button>
        ))}
      </div>
    </details>
  );
  if (!slots.length) return (
    <div className="rounded-2xl border border-dashed border-line bg-panel/40 px-6 py-20 text-center text-sm text-fg-muted">
      选择模型后，可统一提问，也可在卡片中单独提问。
      {restore}
    </div>
  );

  const cards = slots.map(slot => {
    const provider = models.find(item => item.id === slot.providerId);
    const model = provider?.models?.find(item => item.id === slot.modelId);
    const effort = slot.effort === "off" ? "关闭思考" : slot.effort;
    const label = [provider?.name ?? slot.providerId, model?.name ?? slot.modelId, effort].filter(Boolean).join(" · ");
    const chat = chats[slot.uid] ?? empty;
    const changed = !!provider && needsChatConfirmation(chat.turns.at(-1), provider.endpointFingerprint);
    return { slot, provider, model, label, chat, changed };
  });

  function confirmDestinations(selected: typeof cards) {
    const changed = selected.filter(card => card.changed);
    if (!changed.length) return true;
    const destinations = changed.map(({ label, provider }) => {
      const url = provider!.baseUrl;
      let origin: string;
      try { origin = new URL(url).origin; } catch { origin = "地址无法解析"; }
      return label + "（" + (provider!.isLocal ? "本地" : "云端") + "，" + origin + "）";
    });
    return window.confirm("以下卡片的模型服务已变更，或旧记录无法确认原服务。继续将发送对应卡片的完整历史问答、本轮问题和附件。\n\n" +
      destinations.join("\n") + "\n\n确认发送吗？取消后可新建对比。");
  }

  function update(id: string, apply: (chat: Conversation) => Conversation) {
    setChats(prev => ({ ...prev, [id]: apply(prev[id] ?? empty) }));
  }

  async function send(card: typeof cards[number], input: Question, shared: boolean, after?: Promise<void>) {
    const { slot, provider, model, label, chat } = card;
    const id = slot.uid;
    if (!provider || !model || !hasQuestion(input) || requests.current.has(id)) return;
    const message = input.text.trim() || ATTACHMENT_PROMPT;
    const chatAttachmentNames = input.files.map(file => file.name);
    const controller = new ChatTurnRequest(id);
    requests.current.set(id, controller);
    const target: RunTarget = { cardId: id, providerId: provider.id, modelId: model.id, reasoningEffort: slot.effort || undefined, label };
    update(id, prev => ({ ...prev, slot, draft: shared || prev.staged != null ? prev.draft : emptyQuestion, staged: undefined, error: undefined,
      pending: { chatPrompt: message, chatAttachmentNames, modelName: label, thinkingText: "", answerText: "", queued: !!after } }));
    function patchPending(patch: (turn: Turn) => Partial<Turn>) {
      update(id, prev => prev.pending ? { ...prev, pending: { ...prev.pending, ...patch(prev.pending) } } : prev);
    }
    try {
      if (after) {
        await after;
        controller.signal.throwIfAborted();
        patchPending(() => ({ queued: false }));
      }
      const attachments = input.files.length ? await readAttachments(input.files) : undefined;
      controller.signal.throwIfAborted();
      const { id: savedId, result } = await controller.run({
        caseIds: [CHAT_CASE_ID], targets: [target], executionMode: mode, warmup, attachments, repeatCount: 1,
        chat: { message, sessionId: session.current, comparisonId: session.current ? undefined : comparisonId,
          cardOrder: ids, turnCount: chat.turns.length, endpointFingerprint: provider.endpointFingerprint,
          allowDestinationChange: card.changed || undefined },
      }, event => {
        if (requests.current.get(id) !== controller) return;
        if (event.type === "ttft") patchPending(() => ({ liveTtftMs: event.ttftMs }));
        if (event.type === "metrics") patchPending(() => ({ metrics: event.metrics }));
        if (event.type === "delta") {
          const field = event.channel === "thinking" ? "thinkingText" : "answerText";
          patchPending(turn => ({ [field]: turn[field] + event.text }));
        }
        if (event.type === "status") patchPending(() => ({ warming: event.status === "warming_up" }));
      });
      if (requests.current.get(id) !== controller) return;
      session.current = savedId;
      const turn = { chatPrompt: message, chatEndpointFingerprint: provider.endpointFingerprint, chatAttachmentNames, modelName: label, thinkingText: result.thinkingText, answerText: result.answerText, metrics: result.metrics };
      update(id, prev => ({ ...prev, pending: undefined, turns: [...prev.turns, turn] }));
    } catch (err) {
      if (requests.current.get(id) !== controller) return;
      const error = controller.signal.aborted && err instanceof Error && err.name === "AbortError" ? "已停止，本轮未加入上下文" : err instanceof Error ? err.message : String(err);
      update(id, prev => ({ ...prev, pending: undefined, draft: hasQuestion(prev.draft) ? prev.draft : input, error }));
    } finally {
      if (requests.current.get(id) === controller) requests.current.delete(id);
    }
  }

  function sendAll() {
    if (mode !== "manual" && !confirmDestinations(cards)) return;
    let preceding: Promise<void> | undefined;
    for (const card of cards) {
      if (mode === "manual") {
        update(card.slot.uid, prev => ({ ...prev, staged: question, error: undefined }));
      } else {
        // 提前登记所有卡片的控制器，让「全部停止」也能取消排队的请求。
        const task = send(card, question, true, preceding);
        if (mode === "sequential") preceding = task;
      }
    }
    setQuestion(emptyQuestion);
  }

  function swap(source: string, target: string) {
    const next = [...slots];
    const a = ids.indexOf(source);
    const b = ids.indexOf(target);
    [next[a], next[b]] = [next[b], next[a]];
    setSlots(next);
  }

  const columns = cards.length === 1 ? "" : cards.length === 3 ? "md:grid-cols-2 xl:grid-cols-3" : "md:grid-cols-2";
  const staged = cards.filter(card => card.chat.staged != null);
  const action = mode === "manual" ? "分发到卡片" : mode === "sequential" ? "依次发送" : "发送给全部";
  return (
    <div className="space-y-3">
      <div className={`grid auto-rows-[minmax(clamp(350px,calc(100dvh-475px),900px),auto)] grid-cols-1 gap-4 ${columns}`}>
        {cards.map(card => {
          const { slot, chat, label, provider, model } = card;
          const id = slot.uid;
          const unavailable = !provider || !model;
          const latest = chat.pending ?? chat.turns.at(-1);
          const value = chat.staged ?? chat.draft;
          const disabled = unavailable || !!chat.pending || (mode === "sequential" && busy);
          const submit = () => { if (!disabled && hasQuestion(value) && confirmDestinations([card])) void send(card, value, false); };
          return (
            <ReorderableCard key={id} id={id} ids={ids} onSwap={swap}>
              {handle => (
                <article className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-card">
                  <ModelCardHeader cell={{ modelName: label, status: chat.pending?.queued || chat.staged != null ? "pending" : chat.pending?.warming ? "warming_up" : chat.pending ? "running" : chat.error || unavailable ? "error" : chat.turns.length ? "completed" : "pending" }}
                    engine={model?.engine} dragHandle={busy ? undefined : handle}
                    rerunConfig={{ current: slot, providers: models, occupiedKeys: [], addWithoutRun: true }}
                    onAdd={onAdd} addDisabled={busy || cards.length >= 4}
                    onRun={mode === "manual" || chat.staged != null ? submit : undefined}
                    runLabel="运行" runDisabled={disabled || !hasQuestion(value)}
                    onRemove={busy ? undefined : () => setSlots(slots.filter(item => item.uid !== id))}
                    onStop={() => requests.current.get(id)?.stop()} />
                  <ChatMetrics metrics={latest?.metrics} liveTtftMs={latest?.liveTtftMs}
                    live={!!chat.pending && !chat.pending.queued} isLocal={provider?.isLocal} />
                  <Transcript key={comparisonId} chat={chat} label={label} isLocal={provider?.isLocal} />
                  <div className="space-y-2 border-t border-line/70 p-3">
                    {(unavailable || chat.error) && <p role="alert" className="max-h-16 overflow-auto break-words text-xs text-rose-600 dark:text-rose-300">
                      {unavailable ? "模型不可用，请重新选择" : chat.error}
                    </p>}
                    <div className="flex items-center justify-between text-[11px] text-fg-muted">
                      <span className={provider && !provider.isLocal ? "text-amber-700 dark:text-amber-300" : ""}>
                        {provider?.isLocal ? "本地" : "云端"} · {chat.turns.length} 轮问答
                      </span>
                      {chat.staged != null ? (
                        <button type="button" className="text-accent-text" onClick={() => update(id, prev => ({ ...prev, staged: undefined }))}>
                          待运行 · 取消分发
                        </button>
                      ) : <span>{chat.pending?.queued ? "排队中" : "仅发给此模型"}</span>}
                    </div>
                    <QuestionInput key={comparisonId} label={label + " 单独提问"} value={value} disabled={disabled}
                      onChange={draft => update(id, prev => prev.staged != null ? { ...prev, staged: draft } : { ...prev, draft })}
                      onSend={submit} />
                  </div>
                </article>
              )}
            </ReorderableCard>
          );
        })}
      </div>
      {restore}
      <div className="sticky bottom-0 z-10 space-y-2 bg-ink/95 py-2 backdrop-blur">
        <QuestionInput key={comparisonId} action={action} label="统一提问" value={question} onChange={setQuestion}
          disabled={busy || staged.length > 0 || cards.some(card => !card.model)} onSend={sendAll} />
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-fg-muted">
          <span>{staged.length ? `还有 ${staged.length} 张卡片待运行，点击卡片上的运行按钮发送`
            : mode === "manual" ? "分发后可分别编辑，再逐张点击运行" : `共 ${cards.length} 张卡片 · 上下文相互独立`}
            <span className="ml-3 hidden sm:inline">Enter {mode === "manual" ? "分发" : "发送"} · Shift + Enter 换行</span></span>
          {busy ? (
            <button type="button" onClick={() => requests.current.forEach(controller => controller.stop())}
              className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-300"><Square size={12} />全部停止</button>
          ) : (
            <button type="button" className="inline-flex items-center gap-1 text-accent-text" onClick={() => openBoard()}>
              <Plus size={14} />新建对比
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
