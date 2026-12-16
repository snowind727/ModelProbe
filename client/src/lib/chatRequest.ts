import type { CaseModelRunResult, RunStreamEvent, StartRunRequest } from "@shared/types";
import { api, streamRun } from "../api/client";

type ChatRequest = StartRunRequest & { chat: NonNullable<StartRunRequest["chat"]> };

export class ChatTurnRequest {
  private controller = new AbortController();
  private runId?: string;
  private stopping = false;

  constructor(private cardId: string) {}

  get signal() { return this.controller.signal; }

  abort() { this.controller.abort(); }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    if (!this.runId) return this.abort();
    // 保留事件流，等待服务端告知这轮是否已经写入历史。
    void api.stopRunModel(this.runId, this.cardId).catch(() => this.abort());
  }

  async run(body: ChatRequest, onEvent: (event: RunStreamEvent) => void) {
    let result: CaseModelRunResult | undefined;
    let done: Extract<RunStreamEvent, { type: "done" }> | undefined;
    let failure = "";
    try {
      await streamRun(body, this.signal, event => {
        if (event.type === "hello") this.runId = event.runId;
        if (event.type === "result") result = event.result;
        if (event.type === "status" && event.errorMessage) failure = event.errorMessage;
        if (event.type === "fatal") failure = event.message;
        if (event.type === "done") done = event;
        onEvent(event);
      });
    } catch (error) {
      if (!this.runId) throw error;
    }
    if (done?.status === "completed" && result?.status === "completed") {
      return { id: done.runId, result };
    }
    // 连接可能在服务端提交后、done 到达前断开。只认本次请求的结果。
    const id = body.chat.sessionId ?? body.chat.comparisonId;
    if (!done && this.runId && id && !failure) {
      const record = await api.run(id).catch(() => null);
      const saved = record?.results.find(turn => turn.modelId === this.cardId && turn.chatTurnId === this.runId);
      if (saved) return { id, result: saved };
      if (!record) throw new Error("连接中断，无法确认保存状态，请检查历史记录");
    }
    if (done?.status === "aborted") throw new Error("已停止，本轮未加入上下文");
    throw new Error(failure || "回复中断，请重试");
  }
}
