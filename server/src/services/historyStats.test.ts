import assert from "node:assert/strict";
import test from "node:test";
import { formatHistoryResultSource, historyItemStats, historyResultSource } from "../../../shared/history";
import type { CaseModelRunResult, RunRecord, RunResultSummary, RunSummary, SpeedMetrics, VisualRunAttempt } from "../../../shared/types";
import { groupVisualAttempts, snapshotVisualAttempt } from "../../../shared/visualHistory";
import { summarizeRun } from "./runSummary";

function metrics(overrides: Partial<SpeedMetrics> = {}): SpeedMetrics {
  return {
    ttftMs: 10,
    thinkingMs: null,
    decodeMs: 100,
    totalMs: 1000,
    promptTokens: 10,
    thinkingTokens: 0,
    answerTokens: 10,
    completionTokens: 10,
    tokenCountSource: "usage",
    prefillTokensPerSec: 100,
    decodeTokensPerSec: 100,
    e2eTokensPerSec: 10,
    processMemoryMb: null,
    processMemoryDeltaMb: null,
    ...overrides,
  };
}

function summaryResult(overrides: Partial<RunResultSummary> = {}): RunResultSummary {
  return {
    caseId: "case",
    modelId: "model",
    modelName: "Model",
    status: "completed",
    metrics: metrics(),
    hasAnswer: true,
    stageCount: 0,
    completedStageCount: 0,
    ...overrides,
  };
}

function summary(results: RunResultSummary[], cases: RunSummary["cases"] = [{ id: "case", title: "用例", kind: "visual" }]): RunSummary {
  return {
    id: "run",
    createdAt: "2026-12-25T00:00:00.000Z",
    status: "completed",
    executionMode: "sequential",
    warmup: false,
    repeatCount: 1,
    caseTitles: cases.map((item) => item.title),
    modelNames: ["Model"],
    cases,
    models: [{ id: "model", name: "Model", isLocal: true }],
    results,
  };
}

function visualRecord(attempts: VisualRunAttempt[]): RunRecord {
  const latest = attempts.at(-1)!;
  const current: CaseModelRunResult = {
    caseId: "visual",
    modelId: "model",
    modelName: "Model",
    status: latest.status,
    thinkingText: "",
    answerText: latest.answerText,
    rawContent: latest.answerText,
    metrics: latest.metrics,
    visualAttempts: attempts,
  };
  return {
    id: "visual-run",
    createdAt: "2026-12-25T00:00:00.000Z",
    status: "completed",
    request: { caseIds: ["visual"], executionMode: "sequential", warmup: false, repeatCount: 5 },
    cases: [{ id: "visual", title: "画面", kind: "visual", renderMode: "html" }],
    models: [{ id: "model", name: "Model", isLocal: true }],
    results: [current],
  };
}

function visualAttempt(id: string, minute: number, parent?: string): VisualRunAttempt {
  const value = {
    caseId: "visual",
    modelId: "model",
    modelName: "Model",
    status: "completed" as const,
    thinkingText: "",
    answerText: `answer-${id}`,
    rawContent: `answer-${id}`,
    metrics: metrics({ totalMs: 1000 + minute, decodeTokensPerSec: 100 - minute }),
  };
  const attempt = snapshotVisualAttempt(
    value,
    id,
    new Date(Date.UTC(2026, 11, 25, 0, minute)).toISOString(),
    new Date(Date.UTC(2026, 11, 25, 0, minute, 30)).toISOString(),
  );
  if (parent) attempt.visualRetry = { sourceAttemptId: parent, steps: [{ reason: "poor-result", createdAt: "" }] };
  return attempt;
}

test("history rankings exclude no-answer results and invalid positive metrics", () => {
  const item = summary([
    summaryResult({ modelName: "No answer", hasAnswer: false, metrics: metrics({ totalMs: 9, decodeTokensPerSec: 999999 }) }),
    summaryResult({ modelName: "Error", status: "error", metrics: metrics({ totalMs: 1, decodeTokensPerSec: 999999 }) }),
    summaryResult({ modelName: "Answered slow", metrics: metrics({ totalMs: 100, decodeTokensPerSec: 30 }) }),
    summaryResult({ modelName: "Answered fast", metrics: metrics({ totalMs: 500, decodeTokensPerSec: 120 }) }),
    summaryResult({ modelName: "Zero speed", metrics: metrics({ totalMs: 50, decodeTokensPerSec: 0 }) }),
    summaryResult({ modelName: "Zero time", metrics: metrics({ totalMs: 0, decodeTokensPerSec: 80 }) }),
    summaryResult({ modelName: "Invalid speed", metrics: metrics({ totalMs: 400, decodeTokensPerSec: Number.NaN }) }),
    summaryResult({ modelName: "No metrics", metrics: undefined }),
  ]);
  const stats = historyItemStats(item);
  assert.equal(stats.completedCount, 6);
  assert.equal(stats.fastest?.modelName, "Answered fast");
  assert.equal(stats.shortest?.modelName, "Zero speed");
});

test("history rankings show no candidates when every completed result lacks an answer", () => {
  const item = summary([
    summaryResult({ hasAnswer: false, metrics: metrics({ totalMs: 9, decodeTokensPerSec: 999 }) }),
  ]);
  const stats = historyItemStats(item);
  assert.equal(stats.completedCount, 0);
  assert.equal(stats.fastest, null);
  assert.equal(stats.shortest, null);
});

test("non-visual text, chat and context-speed statistics keep positional result numbering", () => {
  const cases: RunSummary["cases"] = [
    { id: "text", title: "文本", kind: "text" },
    { id: "speed", title: "上下文测速", kind: "context-speed" },
  ];
  const item = summary([
    summaryResult({ caseId: "text", modelId: "model-a", modelName: "Text A", metrics: metrics({ totalMs: 300, decodeTokensPerSec: 40 }) }),
    summaryResult({ caseId: "speed", contextLength: 1024, modelId: "model-a", modelName: "Speed A", metrics: metrics({ totalMs: 200, decodeTokensPerSec: 80 }) }),
    summaryResult({ caseId: "speed", contextLength: 2048, modelId: "model-a", modelName: "Speed A", metrics: metrics({ totalMs: 500, decodeTokensPerSec: 60 }) }),
  ], cases);
  const stats = historyItemStats(item);
  assert.equal(stats.completedCount, 3);
  assert.equal(stats.fastest?.contextLength, 1024);
  assert.equal(stats.shortest?.contextLength, 1024);
  assert.equal(formatHistoryResultSource(historyResultSource(item, item.results[0])), "第 1 轮");
  assert.equal(formatHistoryResultSource(historyResultSource(item, item.results[2])), "第 2 轮");
});

test("retrying the first of five visual runs stays in round 1 instead of becoming round 6", () => {
  const attempts = [
    visualAttempt("run-1", 1),
    visualAttempt("run-2", 2),
    visualAttempt("run-3", 3),
    visualAttempt("run-4", 4),
    visualAttempt("run-5", 5),
    visualAttempt("retry-1", 6, "run-1"),
  ];
  const groups = groupVisualAttempts(attempts);
  assert.equal(groups.length, 5);
  assert.deepEqual(groups[0].versions.map((version) => version.id), ["run-1", "retry-1"]);

  const item = summarizeRun(visualRecord(attempts));
  assert.deepEqual(item.results.map((result) => [result.attemptRound, result.attemptRetry]), [
    [1, undefined],
    [2, undefined],
    [3, undefined],
    [4, undefined],
    [5, undefined],
    [1, 1],
  ]);
  const retry = item.results[5];
  assert.deepEqual(historyResultSource(item, retry), { round: 1, retry: 1 });
  assert.equal(formatHistoryResultSource(historyResultSource(item, retry)), "第 1 轮 · 重试 1");
  assert.equal(formatHistoryResultSource(historyResultSource(item, item.results[4])), "第 5 轮");
});

test("chained retries keep incrementing within their original round and legacy visual results start at round 1", () => {
  const chained = summarizeRun(visualRecord([
    visualAttempt("original", 1),
    visualAttempt("retry-1", 2, "original"),
    visualAttempt("retry-2", 3, "retry-1"),
  ]));
  assert.deepEqual(chained.results.map((result) => [result.attemptRound, result.attemptRetry]), [
    [1, undefined],
    [1, 1],
    [1, 2],
  ]);
  assert.equal(formatHistoryResultSource(historyResultSource(chained, chained.results[2])), "第 1 轮 · 重试 2");

  const legacy: RunRecord = {
    id: "legacy-visual",
    createdAt: "2026-12-25T00:00:00.000Z",
    status: "completed",
    request: { caseIds: ["visual"], executionMode: "sequential", warmup: false, repeatCount: 1 },
    cases: [{ id: "visual", title: "画面", kind: "visual" }],
    models: [{ id: "model", name: "Model", isLocal: true }],
    results: [{
      caseId: "visual",
      modelId: "model",
      modelName: "Model",
      status: "completed",
      thinkingText: "PRIVATE_THINKING",
      answerText: "legacy answer",
      rawContent: "legacy answer",
      metrics: metrics(),
    }],
  };
  const oldSummary = summarizeRun(legacy);
  assert.equal(oldSummary.results[0].attemptRound, 1);
  assert.equal(oldSummary.results[0].attemptRetry, undefined);
  assert.equal(formatHistoryResultSource(historyResultSource(oldSummary, oldSummary.results[0])), "第 1 轮");
  assert.doesNotMatch(JSON.stringify(oldSummary), /PRIVATE_THINKING|legacy answer/);
});

test("text and chat summaries do not gain visual attempt round metadata", () => {
  const record: RunRecord = {
    id: "text-run",
    createdAt: "2026-12-25T00:00:00.000Z",
    status: "completed",
    request: { caseIds: ["text"], executionMode: "sequential", warmup: false, repeatCount: 1 },
    cases: [{ id: "text", title: "普通文本", kind: "text" }],
    models: [{ id: "model", name: "Model", isLocal: true }],
    results: [{
      caseId: "text",
      modelId: "model",
      modelName: "Model",
      status: "completed",
      thinkingText: "",
      answerText: "ordinary answer",
      rawContent: "ordinary answer",
      metrics: metrics({ totalMs: 260, decodeTokensPerSec: 55 }),
    }],
  };
  const item = summarizeRun(record);
  assert.equal(item.results[0].attemptRound, undefined);
  assert.equal(item.results[0].attemptRetry, undefined);
  const stats = historyItemStats(item);
  assert.equal(stats.completedCount, 1);
  assert.equal(stats.fastest, item.results[0]);
  assert.equal(stats.shortest, item.results[0]);
});
