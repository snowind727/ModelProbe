import { asChatComparison, needsChatConfirmation } from "../../../shared/chat";
import { ATTACHMENT_PROMPT, CHAT_CASE_ID } from "../../../shared/constants";
import type { RunAttachment, RunRecord, RunTarget, StartRunRequest, TestCase } from "../../../shared/types";
import { HttpError, type getRun, type saveRun } from "./storage";
import { runTargetKey } from "../../../shared/runTargets";

type ChatRequest = NonNullable<StartRunRequest["chat"]>;

export function prepareChat(
  chat: ChatRequest,
  testCase: TestCase,
  existing: RunRecord | null,
  target: RunTarget,
  files: RunAttachment[] = [],
) {
  if (typeof chat.message !== "string" || (!chat.message.trim() && !files.length)) throw new HttpError(400, "请输入问题或上传附件");
  if ((chat.sessionId || existing) && (!existing?.chatSeed || existing.cases[0]?.id !== CHAT_CASE_ID)) {
    throw new HttpError(404, "找不到原会话，请新建对比");
  }
  const { cardId } = target;
  const order = chat.cardOrder;
  if (cardId && (!Array.isArray(order) || order.length > 4 || !order.includes(cardId) ||
      new Set(order).size !== order.length || order.some(id => typeof id !== "string" || !/^card-[a-z0-9-]{1,80}$/.test(id)))) {
    throw new HttpError(400, "对比卡片列表不合法");
  }
  if (!cardId && (existing?.chatCardOrder || chat.comparisonId || order)) throw new HttpError(400, "请选择对比卡片");
  const session = cardId && existing ? asChatComparison(existing) : existing;
  const previous = session?.request.targets?.find(item => item.cardId === cardId);
  if (cardId && previous && (previous.providerId !== target.providerId || previous.modelId !== target.modelId)) {
    throw new HttpError(409, "卡片模型已变更，请新建卡片");
  }
  const turns = (session?.results ?? []).filter(turn => !cardId || turn.modelId === cardId);
  if (chat.turnCount !== turns.length) throw new HttpError(409, "会话已更新，请从历史记录重新打开");
  if (needsChatConfirmation(turns.at(-1), chat.endpointFingerprint) && chat.allowDestinationChange !== true) {
    throw new HttpError(409, "原服务地址已变更或无法确认，请确认接收方后再发送历史问答");
  }
  const seed = session?.chatSeed ?? testCase.messages;
  const messages = [...seed];
  for (const turn of turns) {
    if (!turn.chatPrompt || turn.status !== "completed" || !turn.answerText.trim()) {
      throw new HttpError(409, "会话记录不完整，请新建对比");
    }
    messages.push({ role: "user", content: turn.chatPrompt }, { role: "assistant", content: turn.answerText });
  }
  const prompt = chat.message.trim() || ATTACHMENT_PROMPT;
  // 仅在本轮请求拼接纯文本，让只接收文字的本地模型也可以阅读文本文件。
  const text: string[] = [];
  const attachments: RunAttachment[] = [];
  for (const file of files) {
    if (file.mimeType.startsWith("text/") || /\.(txt|md|csv|json|log|jsonl)$/i.test(file.name)) {
      try {
        const content = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(file.base64, "base64"));
        text.push(`附件「${file.name}」\n${content}`);
        continue;
      } catch {
        // 非 UTF-8 文件交由模型服务处理。
      }
    }
    attachments.push(file);
  }
  messages.push({ role: "user", content: [...text, prompt].join("\n\n") });
  return { seed, messages, attachments: attachments.length ? attachments : undefined,
    session, prompt, order, endpointFingerprint: chat.endpointFingerprint, id: session?.id ?? chat.comparisonId };
}

type Chat = ReturnType<typeof prepareChat>;

function appendChatTurn(record: RunRecord, chat: Chat, session: RunRecord | null): RunRecord {
  const models = new Map([...(session?.models ?? []), ...record.models].map(model => [model.id, model]));
  const targets = new Map([...(session?.request.targets ?? []), ...(record.request.targets ?? [])]
    .map(target => [runTargetKey(target), target]));
  const chatAttachmentNames = record.cases[0].attachmentNames;
  const names = new Set([...(session?.cases[0].attachmentNames ?? []), ...(chatAttachmentNames ?? [])]);
  return {
    ...record,
    cases: [{ ...record.cases[0], attachmentNames: names.size ? [...names] : undefined }],
    id: chat.id ?? record.id,
    chatSeed: session?.chatSeed ?? chat.seed,
    chatCardOrder: chat.order,
    request: { ...record.request, modelIds: [...models.keys()], targets: [...targets.values()] },
    models: [...models.values()],
    results: [...(session?.results ?? []), {
      ...record.results[0], chatPrompt: chat.prompt, chatAttachmentNames,
      chatEndpointFingerprint: chat.endpointFingerprint, chatTurnId: record.id,
    }],
  };
}

// 只串行化同一会话的落盘。删除先取消生成，再等已开始的原子写入结束。
export class ChatSessions {
  private active = new Map<string | symbol, { id?: string; abort: AbortController }>();
  private writes = new Map<string, Promise<RunRecord>>();
  private deletions = new Set<(id?: string) => boolean>();

  async run(id: string | undefined, cardId: string | undefined, handler: (abort: AbortController) => Promise<void>) {
    const key = id ? JSON.stringify([id, cardId ?? "card-original"]) : Symbol();
    if (this.active.has(key)) throw new HttpError(409, "该卡片正在回复，请稍后再试");
    for (const matches of this.deletions) {
      if (matches(id)) throw new HttpError(409, "正在删除会话，请新建对比");
    }
    const abort = new AbortController();
    this.active.set(key, { id, abort });
    try {
      await handler(abort);
    } finally {
      this.active.delete(key);
    }
  }

  async remove(ids: string[] | undefined, remove: () => Promise<void>) {
    const selected = ids && new Set(ids);
    const matches = (id?: string) => !selected || (id != null && selected.has(id));
    this.deletions.add(matches);
    try {
      for (const { id, abort } of this.active.values()) {
        if (matches(id)) abort.abort();
      }
      await Promise.allSettled([...this.writes].filter(([id]) => matches(id)).map(([, write]) => write));
      await remove();
    } finally {
      this.deletions.delete(matches);
    }
  }

  async waitForWrite(id: string) {
    await this.writes.get(id)?.catch(() => undefined);
  }

  async saveTurn(record: RunRecord, chat: Chat, read: typeof getRun, save: typeof saveRun, signal: AbortSignal) {
    const id = chat.id ?? record.id;
    const write = (async () => {
      await this.waitForWrite(id);
      signal.throwIfAborted();
      const latest = chat.id ? await read(id) : null;
      signal.throwIfAborted();
      if ((latest && !latest.chatSeed) || (chat.session && !latest)) throw new Error("会话已变更");
      const next = appendChatTurn(record, chat, latest && chat.order ? asChatComparison(latest) : latest);
      // 一旦开始原子写入就以落盘结果为准，停止请求也会收到实际完成状态。
      await save(next);
      return next;
    })();
    this.writes.set(id, write);
    try {
      return await write;
    } finally {
      if (this.writes.get(id) === write) this.writes.delete(id);
    }
  }
}
