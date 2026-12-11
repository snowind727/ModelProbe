import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import express from "express";
import type { CaseModelRunResult, ModelConfig, RunRecord, RunStreamEvent, StartRunRequest, TestCase, VisualRetryRequest } from "../../../shared/types";
import { snapshotVisualAttempt } from "../../../shared/visualHistory";
import { averageMetrics, type RunChatOptions } from "../services/llmRunner";
import { toPublicModel } from "../services/storage";
import { createRunsRouter } from "./runs";

const html = (n: number) => `<!doctype html><html><body>version ${n}</body></html>`;

const destinationFor = (provider: ModelConfig) => ({ providerId: provider.id, modelId: "a", endpointFingerprint: toPublicModel(provider).endpointFingerprint });

async function fixture(t: TestContext, legacy = false) {
  const testCase: TestCase = { id: "visual", title: "画面", description: "", kind: "visual", renderMode: "html", autoSplit: true,
    messages: [{ role: "user", content: "NEW PROMPT" }] };
  const target = { providerId: "fake", modelId: "a", label: "a" };
  const provider: ModelConfig = { id: "fake", name: "fake", preset: "custom", isLocal: true, baseUrl: "http://local.example.invalid", createdAt: "" };
  const remote = { ...provider, id: "cloud", name: "cloud", isLocal: false, baseUrl: "https://cloud.example.invalid" };
  const destination = destinationFor(provider);
  const initial: CaseModelRunResult = { caseId: "visual", modelId: "fake::a", modelName: "a", status: "completed", thinkingText: "PRIVATE_REASONING",
    answerText: html(0), rawContent: "", originalMessages: [{ role: "user", content: "ORIGINAL PROMPT" }],
    visualDestination: legacy ? undefined : destination };
  initial.visualAttempts = [snapshotVisualAttempt(initial, "original", "2026-12-11T00:00:00Z")];
  let saved: RunRecord = { id: "fixture", createdAt: "", status: "completed",
    request: { caseIds: ["visual"], targets: [target], executionMode: "manual", warmup: false, repeatCount: 1 },
    cases: [{ id: "visual", title: "画面", kind: "visual", renderMode: "html", autoSplit: true }],
    models: [{ id: "fake::a", name: "a", isLocal: true }, { id: "peer", name: "peer", isLocal: false }],
    results: [initial, { ...initial, modelId: "peer", answerText: "PEER", visualAttempts: undefined }] };
  const requests: RunChatOptions[] = [];
  const state = { fail: false, warmupFailure: false, warmups: 0 };
  const app = express();
  app.use(express.json());
  app.use("/api/runs", createRunsRouter({
    readModels: async () => [provider, remote],
    findCase: async (id) => id === "visual" ? testCase : null,
    getRun: async (id) => id === "fixture" ? structuredClone(saved) : null,
    saveRun: async (value) => { saved = structuredClone(value); },
    warmupModel: async () => {
      state.warmups++;
      if (state.warmupFailure) throw new Error("warmup unavailable");
    },
    runChat: async (options) => {
      requests.push(options);
      if (state.fail) throw new Error("service temporarily unavailable");
      const answerText = html(requests.length);
      const metrics = { ...averageMetrics([]), answerTokens: 10, completionTokens: 10, totalMs: 50 };
      options.onDelta?.({ answer: answerText });
      options.onMetrics?.(metrics);
      return { answerText, thinkingText: "", rawContent: answerText, metrics };
    },
  }));
  app.use((error: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status ?? 500).json({ error: error.message });
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/runs`;
  const request = async (
    retry: (Omit<VisualRetryRequest, "destination"> & Partial<Pick<VisualRetryRequest, "destination">>) | undefined,
    override: Partial<StartRunRequest> = {},
  ) => {
    const response = await fetch(`${url}/stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      caseIds: ["visual"], targets: [target], mergeRunId: "fixture", replaceModelId: "fake::a", executionMode: "manual", warmup: false, repeatCount: 1,
      visualRetry: retry ? { destination, ...retry } : undefined, ...override,
    }) });
    const text = await response.text();
    const events = text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)) as RunStreamEvent);
    return { response, text, events };
  };
  return { saved: () => saved, requests, state, request, testCase, url, provider, remote, destination };
}

test("retry endpoint preserves reasons through service failure, recovery and replay without replanning", async (t) => {
  const f = await fixture(t);
  let sourceAttemptId = "original";
  for (const [index, reason] of (["runtime-error", "other-error", "poor-result"] as const).entries()) {
    f.state.fail = index === 1;
    const response = await f.request({ sourceAttemptId, reason, details: `detail ${index + 1}` });
    assert.equal(response.response.status, 200, response.text);
    assert.ok(response.events.some((event) => event.type === "done"));
    assert.equal(f.requests.length, index + 1);
    const result = f.saved().results[0];
    const last = result.visualAttempts!.at(-1)!;
    assert.equal(last.visualRetry?.steps.length, index + 1);
    assert.equal(last.visualRetry?.steps.at(-1)?.reason, reason);
    assert.equal(last.status, index === 1 ? "error" : "completed");
    assert.equal(f.requests[index].messages[0].content, "ORIGINAL PROMPT");
    assert.equal(f.requests[index].messages[1].content, index === 0 ? html(0) : html(1));
    assert.doesNotMatch(JSON.stringify(f.requests[index].messages), /PRIVATE_REASONING|NEW PROMPT/);
    assert.equal(result.visualAttempts![0].answerText, html(0));
    assert.equal(f.saved().results[1].answerText, "PEER");
    sourceAttemptId = last.id;
  }
  const replay = await (await fetch(`${f.url}/fixture`)).json() as RunRecord;
  assert.deepEqual(replay.results[0].visualAttempts!.map((attempt) => attempt.visualRetry?.steps.length ?? 0), [0, 1, 2, 3]);
  assert.ok(replay.results[0].visualAttempts!.every((attempt) => attempt.visualDestination?.endpointFingerprint === f.destination.endpointFingerprint));
  // An independent run does not inherit the preceding retry chain.
  f.testCase.autoSplit = false;
  await f.request(undefined);
  assert.equal(f.saved().results[0].visualAttempts!.at(-1)!.visualRetry, undefined);
});

test("warmup failure produces a distinct retry result and keeps its code available for recovery", async (t) => {
  const f = await fixture(t);
  f.state.warmupFailure = true;
  const first = await f.request({ sourceAttemptId: "original", reason: "other-error" }, { warmup: true });
  assert.equal(first.response.status, 200);
  assert.equal(f.requests.length, 0);
  const failed = f.saved().results[0].visualAttempts!.at(-1)!;
  assert.equal(failed.status, "error");
  assert.equal(failed.visualRetry?.steps.length, 1);
  assert.notEqual(failed.id, "original");
  assert.ok(first.events.some((event) => event.type === "result" && event.result.visualRetry?.steps.length === 1));
  f.state.warmupFailure = false;
  await f.request({ sourceAttemptId: failed.id, reason: "other-error" });
  assert.equal(f.requests[0].messages[1].content, html(0));
  assert.equal(f.saved().results[0].visualAttempts!.at(-1)!.visualRetry?.steps.length, 2);
});

test("invalid retry context is rejected before contacting a model", async (t) => {
  const f = await fixture(t);
  const valid = { sourceAttemptId: "original", reason: "runtime-error" as const };
  assert.equal((await f.request(valid, { repeatCount: 2 })).response.status, 400);
  assert.equal((await f.request(valid, { mergeRunId: undefined })).response.status, 400);
  assert.equal((await f.request({ ...valid, sourceAttemptId: "missing" })).response.status, 404);
  assert.equal((await f.request({ ...valid, stageIndex: 99 })).response.status, 400);
  f.testCase.kind = "text";
  assert.equal((await f.request(valid)).response.status, 400);
  assert.equal(f.requests.length, 0);
});

test("retrying an old version after switching providers requires consent for the shown destination", async (t) => {
  const f = await fixture(t);
  f.testCase.autoSplit = false;
  const destination = destinationFor(f.remote);
  const targets = [{ providerId: destination.providerId, modelId: destination.modelId, label: "cloud model" }];
  await f.request(undefined, { targets });
  assert.deepEqual(f.saved().results[0].visualAttempts?.map((attempt) => attempt.visualDestination), [f.destination, destination]);
  const retry = { sourceAttemptId: "original", reason: "poor-result" as const, destination };
  const context = { targets, replaceModelId: "cloud::a", warmup: true };

  assert.equal((await f.request(retry, context)).response.status, 409);
  assert.equal((await f.request({ ...retry, destination: f.destination, allowDestinationChange: true }, context)).response.status, 409);
  assert.equal(f.requests.length, 1);
  assert.equal(f.state.warmups, 0);

  assert.equal((await f.request({ ...retry, allowDestinationChange: true }, context)).response.status, 200);
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].model.baseUrl, f.remote.baseUrl);
  assert.equal(f.requests[1].messages[0].content, "ORIGINAL PROMPT");
  assert.deepEqual(f.saved().results[0].visualAttempts?.at(-1)?.visualDestination, destination);
});

test("retry requires the current endpoint and explicit consent for unknown historical destinations", async (t) => {
  const f = await fixture(t, true);
  const retry = { sourceAttemptId: "original", reason: "poor-result" as const };
  assert.equal((await f.request(retry)).response.status, 409);

  f.provider.baseUrl += "/new-route";
  assert.equal((await f.request({ ...retry, allowDestinationChange: true })).response.status, 409);
  assert.equal(f.requests.length, 0);

  const current = destinationFor(f.provider);
  assert.equal((await f.request({ ...retry, destination: current, allowDestinationChange: true })).response.status, 200);
  const completed = f.saved().results[0].visualAttempts?.at(-1);
  assert.deepEqual(completed?.visualDestination, current);

  f.provider.baseUrl += "/another-route";
  assert.equal((await f.request({ ...retry, sourceAttemptId: completed!.id, destination: destinationFor(f.provider) })).response.status, 409);
  assert.equal(f.requests.length, 1);
});
