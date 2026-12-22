import assert from "node:assert/strict";
import test from "node:test";
import { buildRunCardViews, computeBestMetrics, getMetricHighlights } from "../../../shared/metricsHighlight";
import type { CaseModelRunResult, RunRecord, SpeedMetrics } from "../../../shared/types";
import { snapshotVisualAttempt } from "../../../shared/visualHistory";
import { mergeVisualCells, visualModelGroups } from "../../../shared/visualGroups";

function makeMetrics(patch: Partial<SpeedMetrics> = {}): SpeedMetrics {
  return {
    ttftMs: 100,
    thinkingMs: 500,
    decodeMs: 1000,
    totalMs: 1100,
    promptTokens: 200,
    thinkingTokens: 50,
    answerTokens: 100,
    completionTokens: 150,
    tokenCountSource: "usage",
    prefillTokensPerSec: 2000,
    decodeTokensPerSec: 120,
    e2eTokensPerSec: 110,
    processMemoryMb: 26000,
    processMemoryDeltaMb: 200,
    processMemoryBaselineMb: 25800,
    processMemorySource: "footprint",
    ...patch,
  };
}

function makeCell(modelId: string, metrics?: Partial<SpeedMetrics>, status: CaseModelRunResult["status"] = "completed"): CaseModelRunResult {
  return {
    caseId: "case-1",
    modelId,
    modelName: modelId,
    status,
    thinkingText: "",
    answerText: "ok",
    rawContent: "ok",
    metrics: metrics ? makeMetrics(metrics) : undefined,
  };
}

test("highlights lowest total duration and lowest local memory delta alongside speed metrics", () => {
  const cells = [
    makeCell("m1", { ttftMs: 58, decodeTokensPerSec: 104.1, prefillTokensPerSec: 6276, totalMs: 186420, processMemoryDeltaMb: 195 }),
    makeCell("m2", { ttftMs: 61, decodeTokensPerSec: 105.5, prefillTokensPerSec: 5967, totalMs: 183911, processMemoryDeltaMb: 151 }),
  ];
  const locals = { m1: true, m2: true };
  const best = computeBestMetrics(cells, locals);

  assert.deepEqual(getMetricHighlights(cells[0], best, locals.m1), {
    hotTtft: true,
    hotDecode: false,
    hotPrefill: true,
    hotTotal: false,
    hotMemory: false,
  });
  assert.deepEqual(getMetricHighlights(cells[1], best, locals.m2), {
    hotTtft: false,
    hotDecode: true,
    hotPrefill: false,
    hotTotal: true,
    hotMemory: true,
  });
});

test("does not highlight memory when only one local model is compared against a cloud model", () => {
  const cells = [
    makeCell("local-m", { totalMs: 2000, processMemoryDeltaMb: 120 }),
    makeCell("cloud-m", { totalMs: 1500, processMemoryMb: null, processMemoryDeltaMb: null }),
  ];
  const locals = { "local-m": true, "cloud-m": false };
  const best = computeBestMetrics(cells, locals);

  assert.equal(best.totalComparable, true);
  assert.equal(best.memoryComparable, false);
  assert.equal(getMetricHighlights(cells[0], best, true).hotMemory, false);
  assert.equal(getMetricHighlights(cells[0], best, true).hotTotal, false);
  assert.equal(getMetricHighlights(cells[1], best, false).hotMemory, false);
  assert.equal(getMetricHighlights(cells[1], best, false).hotTotal, true);
});

test("ignores non-completed cells and handles ties and legacy zero or missing optional fields", () => {
  const cells = [
    makeCell("m1", { totalMs: 1200, processMemoryDeltaMb: 0, processMemoryBaselineMb: undefined, processMemorySource: undefined }),
    makeCell("m2", { totalMs: 1200, processMemoryDeltaMb: -3 }),
    makeCell("m3", { totalMs: 500, processMemoryDeltaMb: 0, ttftMs: 10, decodeTokensPerSec: 999 }, "aborted"),
  ];
  const locals = { m1: true, m2: true, m3: true };
  const best = computeBestMetrics(cells, locals);

  assert.equal(best.total, 1200);
  assert.equal(best.memory, 0);
  assert.equal(getMetricHighlights(cells[0], best, true).hotTotal, true);
  assert.equal(getMetricHighlights(cells[0], best, true).hotMemory, true);
  assert.equal(getMetricHighlights(cells[1], best, true).hotTotal, true);
  assert.equal(getMetricHighlights(cells[1], best, true).hotMemory, true);
  assert.deepEqual(getMetricHighlights(cells[2], best, true), {
    hotTtft: false,
    hotDecode: false,
    hotPrefill: false,
    hotTotal: false,
    hotMemory: false,
  });
});

test("works identically on replayed historical visual runs with merged attempts", () => {
  const historyRun: RunRecord = {
    id: "run-history",
    createdAt: "2026-12-16T11:12:08.291Z",
    status: "completed",
    request: {
      caseIds: ["visual-pomodoro-html"],
      executionMode: "sequential",
      warmup: true,
      repeatCount: 2,
      targets: [
        { providerId: "local-omlx", modelId: "model-a", label: "Model A" },
        { providerId: "local-omlx", modelId: "model-b", label: "Model B" },
      ],
    },
    cases: [{ id: "visual-pomodoro-html", title: "番茄钟", kind: "visual", renderMode: "html" }],
    models: [
      { id: "local-omlx::model-a", name: "Model A", isLocal: true },
      { id: "local-omlx::model-b", name: "Model B", isLocal: true },
    ],
    results: [
      {
        ...makeCell("local-omlx::model-a", { totalMs: 186420, processMemoryDeltaMb: 195 }),
        caseId: "visual-pomodoro-html",
        visualAttempts: [
          {
            id: "a1",
            startedAt: "2026-12-16T11:12:09.000Z",
            modelName: "Model A",
            status: "completed",
            thinkingText: "",
            answerText: "v1",
            rawContent: "v1",
            metrics: makeMetrics({ totalMs: 100000, processMemoryDeltaMb: 90 }),
          },
          {
            id: "a2",
            startedAt: "2026-12-16T11:15:00.000Z",
            modelName: "Model A",
            status: "completed",
            thinkingText: "",
            answerText: "v2",
            rawContent: "v2",
            metrics: makeMetrics({ totalMs: 186420, processMemoryDeltaMb: 195 }),
          },
        ],
      },
      {
        ...makeCell("local-omlx::model-b", { totalMs: 183911, processMemoryDeltaMb: 151 }),
        caseId: "visual-pomodoro-html",
      },
    ],
  };

  const locals = Object.fromEntries(historyRun.models.map((item) => [item.id, item.isLocal]));
  const groups = visualModelGroups(historyRun.models.map((m) => m.id), historyRun.request.targets ?? [], true);
  const viewCells = groups.flatMap((group) => {
    const members = historyRun.results.filter((r) => group.modelIds.includes(r.modelId));
    const merged = mergeVisualCells(members, group.id);
    return merged ? [merged] : [];
  });
  const best = computeBestMetrics(viewCells, locals);

  assert.equal(getMetricHighlights(viewCells[0], best, locals[viewCells[0].modelId]).hotTotal, false);
  assert.equal(getMetricHighlights(viewCells[0], best, locals[viewCells[0].modelId]).hotMemory, false);
  assert.equal(getMetricHighlights(viewCells[1], best, locals[viewCells[1].modelId]).hotTotal, true);
  assert.equal(getMetricHighlights(viewCells[1], best, locals[viewCells[1].modelId]).hotMemory, true);
});

test("switching history moves every highlight between the displayed card and its peer", () => {
  const result = (id: string, value: number) => makeCell(id, {
    ttftMs: value, totalMs: value * 10, processMemoryDeltaMb: value,
    decodeTokensPerSec: 400 - value, prefillTokensPerSec: 4000 - value,
  });
  const a = result("a", 300);
  a.visualAttempts = [snapshotVisualAttempt(result("a", 100), "old"), snapshotVisualAttempt(a, "latest")];
  const b = result("b", 200);
  const locals = { a: true, b: true };
  const latest = buildRunCardViews([a, b], locals, {});
  const selection = { a: { scope: latest[0].selectionScope, id: "old" } };
  const history = buildRunCardViews([a, b], locals, selection);
  const all = (hot: boolean) => ({
    hotTtft: hot, hotDecode: hot, hotPrefill: hot, hotTotal: hot, hotMemory: hot,
  });
  assert.deepEqual(latest.map((card) => card.highlights), [all(false), all(true)]);
  assert.equal(history[0].selectedAttempt?.metrics?.totalMs, 1000);
  assert.deepEqual(history.map((card) => card.highlights), [all(true), all(false)]);
  assert.deepEqual(buildRunCardViews([a, b], locals, { a: undefined }), latest);
  assert.deepEqual(buildRunCardViews([b, a], locals, selection), [history[1], history[0]]);
});

test("failed history, live reruns and newly completed attempts cannot leave stale highlights", () => {
  const a = makeCell("a", { totalMs: 3000 });
  const b = makeCell("b", { totalMs: 2000 });
  a.visualAttempts = [
    snapshotVisualAttempt(makeCell("a", { totalMs: 100 }, "error"), "failed"),
    snapshotVisualAttempt(makeCell("a", { totalMs: 1000 }), "old"),
    snapshotVisualAttempt(a, "latest"),
  ];
  const scope = buildRunCardViews([a, b], {}, {})[0].selectionScope;
  const failed = buildRunCardViews([a, b], {}, { a: { scope, id: "failed" } });
  assert.equal(failed[0].selectedAttempt?.status, "error");
  assert.deepEqual(failed.map((card) => card.highlights.hotTotal), [false, false]);

  const selection = { a: { scope, id: "old" } };
  const running = buildRunCardViews([{ ...a, status: "running" }, b], {}, selection);
  assert.equal(running[0].selectedAttempt, undefined);
  assert.deepEqual(running.map((card) => card.highlights.hotTotal), [false, false]);

  a.visualAttempts.push(snapshotVisualAttempt(a, "new"));
  const completed = buildRunCardViews([a, b], {}, selection);
  assert.equal(completed[0].selectedAttempt, undefined);
  assert.deepEqual(completed.map((card) => card.highlights.hotTotal), [false, true]);
});
