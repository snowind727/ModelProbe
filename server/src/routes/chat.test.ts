import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import express from "express";
import { CHAT_CASE_ID } from "../../../shared/constants";
import type { ModelConfig, RunRecord, RunStreamEvent, StartRunRequest } from "../../../shared/types";
import { averageMetrics, type RunChatOptions } from "../services/llmRunner";
import { summarizeRun } from "../services/runSummary";
import { findCase, HttpError, toPublicModel } from "../services/storage";
import { createRunsRouter } from "./runs";

async function fixture(t: TestContext) {
  const providers: ModelConfig[] = ["a", "b"].map(id => ({
    id, name: id, preset: "custom", createdAt: "", isLocal: id === "a",
    baseUrl: `https://${id}.example.invalid`, models: [{ id, name: id }],
  }));
  const chatCase = await findCase(CHAT_CASE_ID);
  assert.ok(chatCase?.builtin && chatCase.kind === "text");
  const seed = structuredClone(chatCase.messages);
  const calls: RunChatOptions[] = [];
  const warmups: string[] = [];
  const records = new Map<string, RunRecord>();
  const hooks: {
    read?: () => Promise<void>;
    save?: () => Promise<void>;
    generate?: (options: RunChatOptions) => Promise<void>;
  } = {};
  const app = express();
  app.use(express.json());
  app.use("/api/runs", createRunsRouter({
    findCase: async id => id === CHAT_CASE_ID ? chatCase : null,
    readModels: async () => providers,
    warmupModel: async model => { warmups.push(model.modelId!); },
    getRun: async id => { await hooks.read?.(); return records.get(id) ?? null; },
    deleteRun: async id => { records.delete(id); },
    deleteRuns: async ids => { ids.forEach(id => records.delete(id)); },
    clearRuns: async () => { records.clear(); },
    saveRun: async record => {
      await hooks.save?.();
      records.set(record.id, JSON.parse(JSON.stringify(record)));
    },
    runChat: async options => {
      calls.push(options);
      await hooks.generate?.(options);
      const prompt = options.messages.at(-1)?.content;
      if (prompt === "fail") throw new Error("offline");
      const answerText = prompt === "empty" ? "" : "reply-" + prompt?.split("\n").at(-1);
      options.onDelta?.({ answer: answerText });
      return { answerText, thinkingText: "PRIVATE_THINKING", rawContent: "PRIVATE_RAW",
        metrics: averageMetrics([]), aborted: prompt === "stop" };
    },
  }));
  app.use((err: HttpError, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status || 500).json({ error: err.message });
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/runs`;
  async function send(index: number, message: string, sessionId?: string, turnCount = 0, override: Partial<StartRunRequest> = {}) {
    const provider = providers[index];
    const response = await fetch(url + "/stream", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caseIds: [CHAT_CASE_ID], executionMode: "sequential", warmup: false, repeatCount: 1,
        targets: [{ providerId: provider.id, modelId: provider.id }],
        chat: { message, sessionId, turnCount, endpointFingerprint: toPublicModel(provider).endpointFingerprint },
        ...override,
      }),
    });
    const events: RunStreamEvent[] = (await response.text()).split("\n").filter(line => line.startsWith("data: "))
      .map(line => JSON.parse(line.slice(6)));
    return { status: response.status, events, done: events.find(event => event.type === "done") };
  }

  const comparisonId = "chat-" + "a".repeat(32);
  const cardOrder = ["card-left", "card-right"];
  function ask(index: number, message: string, count: number, cardId = cardOrder[index], board = comparisonId, allowDestinationChange = false) {
    const provider = providers[index];
    return send(index, message, undefined, count, {
      targets: [{ providerId: provider.id, modelId: provider.id, cardId }],
      chat: {
        message, turnCount: count, allowDestinationChange, cardOrder: cardId === "card-original" ? ["card-original"] : cardOrder,
        ...(count ? { sessionId: board } : { comparisonId: board }),
        endpointFingerprint: toPublicModel(provider).endpointFingerprint,
      },
    });
  }
  return { ask, send, providers, records, calls, warmups, hooks, url, comparisonId, cardOrder, seed, chatCase };
}

test("chat comparisons isolate parallel card histories and can resume legacy conversations", async t => {
  const { ask, send, providers, records, calls, warmups, hooks, url, comparisonId, cardOrder, seed, chatCase } = await fixture(t);
  hooks.save = () => new Promise(resolve => setTimeout(resolve, 10));
  const first = await send(0, "one");
  const id = first.done?.runId;
  assert.ok(id);
  assert.equal(first.done?.status, "completed");
  assert.ok(first.events.some(event => event.type === "delta" && event.text === "reply-one"));
  chatCase.messages = [{ role: "system", content: "NEW_SEED" }];
  assert.equal((await send(1, "   ", id, 1)).status, 400);
  assert.equal((await send(1, "stale", id, 0)).status, 409);
  assert.equal((await send(1, "stale", id, 1, { chat: { message: "stale", sessionId: id, turnCount: 1, endpointFingerprint: "changed" } })).status, 409);
  assert.equal((await send(1, "missing", "unknown", 1)).status, 404);
  assert.equal(calls.length, 1);
  for (const prompt of ["fail", "stop", "empty"]) {
    assert.equal((await send(0, prompt, id, 1)).done?.status, prompt === "stop" ? "aborted" : "error");
    assert.equal(records.get(id)?.results.length, 1);
  }
  assert.equal((await send(1, "two", id, 1)).status, 409);
  const switchProvider = (index: number, message: string, turnCount: number) => send(index, message, id, turnCount, {
    chat: { message, turnCount, sessionId: id, allowDestinationChange: true, endpointFingerprint: toPublicModel(providers[index]).endpointFingerprint },
  });
  assert.equal((await switchProvider(1, "two", 1)).done?.runId, id);
  assert.equal(calls.at(-1)?.model.modelId, "b");
  assert.deepEqual(calls.at(-1)?.messages, [...seed, { role: "user", content: "one" },
    { role: "assistant", content: "reply-one" }, { role: "user", content: "two" }]);
  assert.equal((await switchProvider(0, "three", 2)).done?.runId, id);
  assert.deepEqual(calls.at(-1)?.messages, [...calls.at(-2)!.messages,
    { role: "assistant", content: "reply-two" }, { role: "user", content: "three" }]);
  assert.equal(records.size, 1);
  const replay = await (await fetch(url + "/" + id)).json() as RunRecord;
  assert.deepEqual(replay.results.map(turn => turn.chatPrompt), ["one", "two", "three"]);
  const summary = summarizeRun(replay);
  assert.deepEqual(summary.results.map(turn => turn.modelId), ["a::a", "b::b", "a::a"]);
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE_|chatPrompt|reply-|chatSeed/);
  assert.notEqual((await send(1, "fresh")).done?.runId, id);
  assert.deepEqual(calls.at(-1)?.messages, [...chatCase.messages, { role: "user", content: "fresh" }]);
  assert.equal(records.size, 2);

  const initial = await Promise.all([ask(0, "same", 0), ask(1, "same", 0)]);
  assert.ok(initial.every(item => item.done?.runId === comparisonId));
  assert.equal(records.get(comparisonId)?.results.length, 2);
  assert.deepEqual(calls.at(-1)?.messages, calls.at(-2)?.messages);
  assert.equal((await ask(1, "wrong provider", 1, cardOrder[0])).status, 409);
  const partial = await Promise.all([ask(0, "only-left", 1), ask(1, "fail", 1)]);
  assert.deepEqual(partial.map(item => item.done?.status), ["completed", "error"]);
  assert.equal(records.get(comparisonId)?.results.length, 3);
  await Promise.all([ask(0, "again", 2), ask(1, "again", 1)]);
  const left = calls.slice(-2).find(item => item.model.modelId === "a")!;
  const right = calls.slice(-2).find(item => item.model.modelId === "b")!;
  assert.deepEqual(left.messages.map(item => item.content), ["NEW_SEED", "same", "reply-same", "only-left", "reply-only-left", "again"]);
  assert.deepEqual(right.messages.map(item => item.content), ["NEW_SEED", "same", "reply-same", "again"]);
  const comparison = records.get(comparisonId)!;
  assert.deepEqual(comparison.chatCardOrder, cardOrder);
  assert.equal(comparison.results.length, 5);
  assert.equal(comparison.models.length, 2);
  assert.equal(records.size, 3);
  assert.equal((await ask(0, "resume", 3, "card-original", id)).done?.runId, id);
  assert.equal(records.get(id)?.results.length, 4);
  assert.ok(records.get(id)?.results.every(turn => turn.modelId === "card-original"));

  assert.deepEqual(warmups, []);
  const image = { name: "photo.png", mimeType: "image/png", size: 3, base64: "YWJj" };
  const pdf = { name: "report.pdf", mimeType: "application/pdf", size: 3, base64: "ZGVm" };
  const text = { name: "notes.md", mimeType: "text/markdown", size: 12, base64: Buffer.from("private-note").toString("base64") };
  const upload = await send(0, "compare", comparisonId, 3, {
    warmup: true, attachments: [image, text, pdf],
    targets: [{ providerId: "a", modelId: "a", cardId: cardOrder[0] }],
    chat: { message: "compare", sessionId: comparisonId, turnCount: 3, cardOrder, endpointFingerprint: toPublicModel(providers[0]).endpointFingerprint },
  });
  assert.equal(upload.done?.status, "completed");
  assert.deepEqual(warmups, ["a"]);
  assert.deepEqual(upload.events.filter(event => event.type === "status").map(event => event.status), ["warming_up", "running"]);
  assert.deepEqual(calls.at(-1)?.attachments, [image, pdf]);
  assert.equal(calls.at(-1)?.messages.at(-1)?.content, "附件「notes.md」\nprivate-note\n\ncompare");
  const saved = records.get(comparisonId)!;
  assert.equal(saved.request.warmup, true);
  assert.deepEqual(saved.results.at(-1)?.chatAttachmentNames, ["photo.png", "notes.md", "report.pdf"]);
  assert.doesNotMatch(JSON.stringify(saved), /private-note|YWJj|ZGVm/);
  await ask(0, "follow-up", 4);
  assert.equal(calls.at(-1)?.attachments, undefined);
  assert.doesNotMatch(JSON.stringify(calls.at(-1)?.messages), /private-note/);
  assert.equal((await send(1, "", undefined, 0, { attachments: [image] })).done?.status, "completed");
  assert.equal((await send(1, "too many", undefined, 0, { attachments: Array(11).fill(image) })).status, 400);
});

test("a changed or unknown endpoint requires consent before sending any history, even after a configuration refresh", async t => {
  const { ask, providers, records, calls, comparisonId, cardOrder } = await fixture(t);
  await ask(0, "private", 0);
  const first = records.get(comparisonId)!.results[0];
  assert.equal(first.chatEndpointFingerprint, toPublicModel(providers[0]).endpointFingerprint);
  providers[0].baseUrl = "https://new.example.invalid";
  assert.equal((await ask(0, "continue", 1)).status, 409);
  assert.equal(calls.length, 1);
  assert.equal((await ask(1, "independent", 0)).done?.status, "completed");
  assert.equal((await ask(0, "continue", 1, cardOrder[0], comparisonId, true)).done?.status, "completed");
  assert.equal(calls.at(-1)?.messages.at(-3)?.content, "private");
  assert.equal((await ask(0, "again", 2)).done?.status, "completed");
  delete records.get(comparisonId)!.results.at(-1)!.chatEndpointFingerprint;
  assert.equal((await ask(0, "old record", 3)).status, 409);
  assert.equal((await ask(0, "old record", 3, cardOrder[0], comparisonId, true)).done?.status, "completed");
});

function barrier() {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  return { entered, enter, release, wait: () => { enter(); return blocked; } };
}

for (const method of ["single", "batch", "clear"]) {
  test(`chat ${method} deletion invalidates slow parallel first turns`, { timeout: 5000 }, async t => {
    const { ask, records, hooks, url, comparisonId } = await fixture(t);
    const slow = barrier();
    hooks.generate = async options => {
      if (options.model.modelId === "b") await slow.wait();
    };
    const pending = ask(1, "slow", 0);
    await slow.entered;
    await ask(0, "fast", 0);
    assert.equal(records.get(comparisonId)?.results.length, 1);
    const response = method === "batch"
      ? await fetch(url + "/batch-delete", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [comparisonId] }),
      })
      : await fetch(method === "clear" ? url : url + "/" + comparisonId, { method: "DELETE" });
    assert.equal(response.status, 200);
    assert.equal(records.has(comparisonId), false);
    slow.release();
    assert.equal((await pending).done?.status, "aborted");
    assert.equal(records.has(comparisonId), false);
  });
}

// 通过真实客户端请求和本地 HTTP 流，控制停止、丢包与原子写入的先后顺序。
async function clientFixture(t: TestContext) {
  const fixtureData = await fixture(t);
  const { providers, url, cardOrder, comparisonId } = fixtureData;
  const { ChatTurnRequest } = await import(new URL("../../../client/src/lib/chatRequest.ts", import.meta.url).href);
  const request = new ChatTurnRequest(cardOrder[0]);
  const stopped = barrier();
  const originalFetch = globalThis.fetch;
  let loseDone = false;
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const response = await originalFetch(new URL(input, url), init);
    if (input.endsWith("/stop-model")) stopped.enter();
    if (loseDone && input.endsWith("/stream")) {
      const content = await response.text();
      return new Response(content.split("\n").filter(line => !line.includes('"type":"done"')).join("\n"));
    }
    return response;
  });
  const body: StartRunRequest = {
    caseIds: [CHAT_CASE_ID], executionMode: "sequential", repeatCount: 1, warmup: false,
    targets: [{ cardId: cardOrder[0], providerId: "a", modelId: "a" }],
    chat: { comparisonId, cardOrder, turnCount: 0, endpointFingerprint: toPublicModel(providers[0]).endpointFingerprint, message: "hello" },
  };
  const hello = barrier();
  const run = () => request.run(body, (event: RunStreamEvent) => { if (event.type === "hello") hello.enter(); });
  return { ...fixtureData, request, run, hello: hello.entered, stopped: stopped.entered, dropDone: () => { loseDone = true; } };
}

test("stop while reading history cancels the write and permits an immediate retry", { timeout: 5000 }, async t => {
  const { hooks, request, run, hello, stopped, records, ask } = await clientFixture(t);
  const read = barrier();
  let reads = 0;
  hooks.read = async () => { if (++reads === 2) await read.wait(); };
  const response = run();
  await Promise.all([hello, read.entered]);
  request.stop();
  await stopped;
  read.release();
  await assert.rejects(response, /已停止/);
  assert.equal(records.size, 0);
  assert.equal((await ask(0, "retry", 0)).done?.status, "completed");
});

test("stop after the atomic write starts keeps the committed answer and next turn in sync", { timeout: 5000 }, async t => {
  const { hooks, request, run, hello, stopped, ask, comparisonId } = await clientFixture(t);
  const write = barrier();
  hooks.save = write.wait;
  const response = run();
  await Promise.all([hello, write.entered]);
  request.stop();
  await stopped;
  write.release();
  assert.equal((await response).id, comparisonId);
  assert.equal((await ask(0, "next", 1)).done?.status, "completed");
});

test("a lost done event recovers the exact committed turn from history", async t => {
  const { run, dropDone, records, comparisonId } = await clientFixture(t);
  dropDone();
  const recovered = await run();
  const saved = records.get(comparisonId)!.results[0];
  assert.ok(saved.chatTurnId);
  assert.deepEqual(recovered, { id: comparisonId, result: saved });
});

test("deletion waits for a write in progress and blocks new turns only on that board", { timeout: 5000 }, async t => {
  const { ask, hooks, calls, records, comparisonId, url } = await fixture(t);
  await ask(0, "initial", 0);
  const write = barrier();
  hooks.save = write.wait;
  const pending = ask(0, "saving", 1);
  await write.entered;
  const cancelled = once(calls.at(-1)!.signal!, "abort");
  const deletion = fetch(url + "/" + comparisonId, { method: "DELETE" });
  await cancelled;
  hooks.save = undefined;
  assert.equal((await ask(1, "late", 0)).status, 409);
  const other = "chat-" + "b".repeat(32);
  assert.equal((await ask(1, "unrelated", 0, "card-right", other)).done?.status, "completed");
  write.release();
  await pending;
  assert.equal((await deletion).status, 200);
  assert.equal(records.has(comparisonId), false);
  assert.equal(records.get(other)?.results.length, 1);
});
