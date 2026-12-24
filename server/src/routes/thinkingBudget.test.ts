import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import express from "express";
import type { ModelConfig, RunRecord, RunStreamEvent, StartRunRequest, TestCase } from "../../../shared/types";
import { averageMetrics, type RunChatOptions } from "../services/llmRunner";
import { resolveThinkingBudget } from "../services/tokenBudget";
import { createRunsRouter } from "./runs";

async function fixture(t: TestContext) {
  const testCase: TestCase = {
    id: "visual",
    title: "画面",
    description: "",
    kind: "visual",
    renderMode: "svg",
    maxTokens: 16384,
    messages: [{ role: "user", content: "draw" }],
  };
  const omlx: ModelConfig = {
    id: "omlx",
    name: "oMLX",
    preset: "omlx",
    isLocal: true,
    baseUrl: "http://127.0.0.1:8000/v1",
    createdAt: "",
    models: [{ id: "m", name: "m" }],
  };
  const cloud: ModelConfig = {
    id: "cloud",
    name: "Cloud",
    preset: "custom",
    isLocal: false,
    baseUrl: "https://cloud.example.invalid/v1",
    createdAt: "",
    models: [{ id: "c", name: "c" }],
  };
  const calls: RunChatOptions[] = [];
  const records = new Map<string, RunRecord>();
  const app = express();
  app.use(express.json());
  app.use("/api/runs", createRunsRouter({
    readModels: async () => [omlx, cloud],
    findCase: async (id) => id === testCase.id ? testCase : null,
    getRun: async (id) => records.has(id) ? structuredClone(records.get(id)!) : null,
    saveRun: async (record) => { records.set(record.id, structuredClone(record)); },
    deleteRun: async (id) => { records.delete(id); },
    deleteRuns: async (ids) => { ids.forEach((id) => records.delete(id)); },
    clearRuns: async () => { records.clear(); },
    warmupModel: async () => undefined,
    runChat: async (options) => {
      calls.push(options);
      const answerText = "<svg></svg>";
      options.onDelta?.({ answer: answerText });
      return { answerText, thinkingText: "", rawContent: answerText, metrics: averageMetrics([]) };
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
  const url = `http://127.0.0.1:${address.port}/api/runs/stream`;
  async function run(body: Partial<StartRunRequest>) {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caseIds: ["visual"],
        executionMode: "manual",
        warmup: false,
        repeatCount: 1,
        ...body,
      }),
    });
    if (response.status !== 200) return { response, events: [] as RunStreamEvent[], record: undefined };
    const events = (await response.text()).split("\n")
      .filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)) as RunStreamEvent);
    const done = events.find((event): event is Extract<RunStreamEvent, { type: "done" }> => event.type === "done");
    return { response, events, record: done ? records.get(done.runId) : undefined };
  }
  return { calls, records, run };
}

test("manual visual runs save thinking budget on a non-oMLX first run and merge it for later oMLX runs", async (t) => {
  const { calls, run } = await fixture(t);
  const cloudTarget = { providerId: "cloud", modelId: "c", label: "Cloud · c" };
  const omlxTarget = { providerId: "omlx", modelId: "m", label: "oMLX · m" };

  const first = await run({
    targets: [cloudTarget],
    boardTargets: [cloudTarget, omlxTarget],
    overrideParams: { thinkingBudgetRatio: 0.5 },
  });
  assert.equal(first.response.status, 200);
  assert.ok(first.record);
  assert.equal(first.record.request.overrideParams?.thinkingBudgetRatio, 0.5);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model.id, "cloud::c");
  assert.equal(calls[0].thinkingBudget, undefined);
  assert.equal(first.record.results.find((item) => item.modelId === "omlx::m")?.status, "pending");

  const second = await run({
    targets: [omlxTarget],
    boardTargets: [cloudTarget, omlxTarget],
    mergeRunId: first.record.id,
    replaceModelId: "omlx::m",
    overrideParams: { thinkingBudgetRatio: 0.5 },
  });
  assert.equal(second.response.status, 200);
  assert.ok(second.record);
  assert.equal(second.record.request.overrideParams?.thinkingBudgetRatio, 0.5);
  assert.equal(calls[1].model.id, "omlx::m");
  assert.equal(calls[1].thinkingBudget, resolveThinkingBudget({ maxTokens: 16384, ratio: 0.5 }));
  assert.ok(second.record.results.every((item) => item.status === "completed"));

  const updated = await run({
    targets: [omlxTarget],
    mergeRunId: second.record.id,
    replaceModelId: "omlx::m",
    overrideParams: { thinkingBudgetRatio: 0.3 },
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.record?.request.overrideParams?.thinkingBudgetRatio, 0.3);
  assert.equal(calls[2].thinkingBudget, resolveThinkingBudget({ maxTokens: 16384, ratio: 0.3 }));

  // 旧客户端单卡重跑未携带 overrideParams 时，沿用已保存的整场配置。
  const inherited = await run({
    targets: [omlxTarget],
    mergeRunId: updated.record!.id,
    replaceModelId: "omlx::m",
  });
  assert.equal(inherited.response.status, 200);
  assert.equal(inherited.record?.request.overrideParams?.thinkingBudgetRatio, 0.3);
  assert.equal(calls[3].thinkingBudget, resolveThinkingBudget({ maxTokens: 16384, ratio: 0.3 }));

  // 显式传入空 overrideParams 表示恢复不限，并同步清空历史记录配置。
  const cleared = await run({
    targets: [omlxTarget],
    mergeRunId: inherited.record!.id,
    replaceModelId: "omlx::m",
    overrideParams: {},
  });
  assert.equal(cleared.response.status, 200);
  assert.equal(cleared.record?.request.overrideParams, undefined);
  assert.equal(calls[4].thinkingBudget, undefined);
});

test("merged updates preserve temperature and keep actual request parameters consistent with saved history", async (t) => {
  const { calls, run } = await fixture(t);
  const omlxTarget = { providerId: "omlx", modelId: "m", label: "oMLX · m" };

  const first = await run({
    targets: [omlxTarget],
    overrideParams: { temperature: 0.7, thinkingBudgetRatio: 0.5 },
  });
  assert.equal(first.response.status, 200);
  assert.ok(first.record);
  assert.deepEqual(first.record.request.overrideParams, { temperature: 0.7, thinkingBudgetRatio: 0.5 });
  assert.equal(calls[0].temperature, 0.7);
  assert.equal(calls[0].thinkingBudget, resolveThinkingBudget({ maxTokens: 16384, ratio: 0.5 }));

  const updated = await run({
    targets: [omlxTarget],
    mergeRunId: first.record.id,
    replaceModelId: "omlx::m",
    overrideParams: { thinkingBudgetRatio: 0.2 },
  });
  assert.equal(updated.response.status, 200);
  assert.deepEqual(updated.record?.request.overrideParams, { temperature: 0.7, thinkingBudgetRatio: 0.2 });
  assert.equal(calls[1].temperature, 0.7);
  assert.equal(calls[1].thinkingBudget, resolveThinkingBudget({ maxTokens: 16384, ratio: 0.2 }));

  const temperatureOnly = await run({
    targets: [omlxTarget],
    mergeRunId: updated.record!.id,
    replaceModelId: "omlx::m",
    overrideParams: { temperature: 0.4 },
  });
  assert.equal(temperatureOnly.response.status, 200);
  assert.deepEqual(temperatureOnly.record?.request.overrideParams, { temperature: 0.4, thinkingBudgetRatio: 0.2 });
  assert.equal(calls[2].temperature, 0.4);
  assert.equal(calls[2].thinkingBudget, resolveThinkingBudget({ maxTokens: 16384, ratio: 0.2 }));

  const cleared = await run({
    targets: [omlxTarget],
    mergeRunId: temperatureOnly.record!.id,
    replaceModelId: "omlx::m",
    overrideParams: {},
  });
  assert.equal(cleared.response.status, 200);
  assert.deepEqual(cleared.record?.request.overrideParams, { temperature: 0.4 });
  assert.equal(calls[3].temperature, 0.4);
  assert.equal(calls[3].thinkingBudget, undefined);
});

test("backend emits thinking_budget only for oMLX models with reasoning enabled", async (t) => {
  const { calls, run } = await fixture(t);
  const cloudTarget = { providerId: "cloud", modelId: "c", label: "Cloud · c" };
  const omlxOffTarget = { providerId: "omlx", modelId: "m", reasoningEffort: "off", label: "oMLX · m · off" };

  const offRun = await run({
    targets: [omlxOffTarget],
    boardTargets: [cloudTarget, omlxOffTarget],
    overrideParams: { thinkingBudgetRatio: 0.5 },
  });
  assert.equal(offRun.response.status, 200);
  assert.equal(offRun.record?.request.overrideParams?.thinkingBudgetRatio, 0.5);
  assert.equal(calls[0].model.id, "omlx::m::off");
  assert.equal(calls[0].thinkingBudget, undefined);

  const cloudRun = await run({
    targets: [cloudTarget],
    mergeRunId: offRun.record!.id,
    replaceModelId: "cloud::c",
    overrideParams: { thinkingBudgetRatio: 0.5 },
  });
  assert.equal(cloudRun.response.status, 200);
  assert.equal(calls[1].model.id, "cloud::c");
  assert.equal(calls[1].thinkingBudget, undefined);
  assert.equal(cloudRun.record?.request.overrideParams?.thinkingBudgetRatio, 0.5);

  const invalid = await run({
    targets: [cloudTarget],
    overrideParams: { thinkingBudgetRatio: 1 },
  });
  assert.equal(invalid.response.status, 400);
  assert.equal(calls.length, 2);
});
