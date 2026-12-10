import assert from "node:assert/strict";
import test from "node:test";
import type { CaseModelRunResult, RunRecord, RunTarget, VisualRunAttempt } from "../../../shared/types";
import { mergeVisualCells, visualModelGroups } from "../../../shared/visualGroups";
import { mergeVisualHistory, snapshotVisualAttempt } from "../../../shared/visualHistory";
import { applyRunEvent, type RunCellView } from "../../../shared/runEvents";
import { mergeRunRecord } from "./runMerge";
import { summarizeRun } from "./runSummary";

const target = (id: string, effort = "high", provider = "provider"): RunTarget => ({
  cardId: id, providerId: provider, modelId: "qwen", reasoningEffort: effort, label: `Qwen · ${effort}`,
});
function cell(modelId: string, times: number[]): CaseModelRunResult {
  const attempts: VisualRunAttempt[] = times.map((time) => ({
    id: `attempt-${time}`, startedAt: `2026-12-09T01:${String(time).padStart(2, "0")}:00.000Z`,
    modelName: "Qwen · high", status: "completed", thinkingText: "PRIVATE_THINKING", answerText: `PRIVATE_ANSWER_${time}`, rawContent: "PRIVATE_RAW",
    stages: [{ title: "画面", task: "构图", kind: "generation", status: "completed", thinkingText: "PRIVATE_STAGE", answerText: "PRIVATE_HTML", code: `PRIVATE_CODE_${time}` }],
  }));
  return { caseId: "visual", modelId, ...attempts.at(-1)!, visualAttempts: attempts };
}
function record(): RunRecord {
  return {
    id: "record", createdAt: "2026-12-09T00:00:00.000Z", status: "completed",
    request: { caseIds: ["visual"], executionMode: "manual", warmup: false, repeatCount: 1, targets: [target("a"), target("b", "low"), target("c")] },
    cases: [{ id: "visual", title: "画面", kind: "visual", renderMode: "html" }],
    models: [{ id: "a", name: "Qwen · high", isLocal: true }, { id: "b", name: "Qwen · low", isLocal: true }, { id: "c", name: "Qwen · high", isLocal: true }],
    results: [cell("a", [1, 5]), cell("b", [2]), cell("c", [3, 4])],
  };
}

test("duplicate cards group by provider, model and effort while preserving independent storage IDs", () => {
  assert.deepEqual(visualModelGroups(["a", "b", "c", "d", "e", "unknown"], [target("a"), target("b", "low"), target("c"), target("d", "high", "other"), { ...target("e"), modelId: "other" }]), [
    { id: "a", modelIds: ["a", "c"] }, { id: "b", modelIds: ["b"] }, { id: "d", modelIds: ["d"] }, { id: "e", modelIds: ["e"] }, { id: "unknown", modelIds: ["unknown"] },
  ]);
  assert.equal(visualModelGroups(["a", "c"], [target("a"), target("c")], false).length, 2);
  assert.equal(visualModelGroups(["a", "c"], [target("a", ""), { ...target("c"), reasoningEffort: undefined }]).length, 1);
});

test("interleaved histories sort by actual run time and inline shows the latest across all cards", () => {
  const first = cell("a", [1, 5]), second = cell("c", [3, 4]);
  const original = JSON.stringify([first, second]);
  const merged = mergeVisualCells([first, second], "a")!;
  assert.deepEqual(merged.visualAttempts?.map((item) => item.id), ["attempt-1", "attempt-3", "attempt-4", "attempt-5"]);
  assert.equal(merged.answerText, "PRIVATE_ANSWER_5");
  assert.equal(merged.stages?.[0].code, "PRIVATE_CODE_5");
  assert.equal(merged.modelId, "a");
  assert.equal(JSON.stringify([first, second]), original);
  assert.equal(mergeVisualCells([], "a"), undefined);
});

test("repeated delivery deduplicates attempts without losing updated results or legacy output", () => {
  const old = { ...cell("a", [1]), visualAttempts: undefined };
  const first = cell("b", [3, 1]);
  const update = cell("c", [3]);
  update.visualAttempts![0].answerText = "updated";
  const merged = mergeVisualCells([old, first, update], "a")!;
  assert.deepEqual(merged.visualAttempts?.map((item) => item.id), ["legacy:visual:a", "attempt-1", "attempt-3"]);
  assert.equal(merged.answerText, "updated");
  assert.equal(merged.visualAttempts?.[0].startedAt, undefined);
});

test("running member streams in the combined card while preserving completed timeline", () => {
  const first = cell("a", [5]);
  const current: RunCellView = { ...cell("c", [3]), status: "running", answerText: "stream", liveTtftMs: 123 };
  const merged = mergeVisualCells<RunCellView>([first, current], "a")!;
  assert.equal(merged.status, "running");
  assert.equal(merged.answerText, "stream");
  assert.equal(merged.liveTtftMs, 123);
  assert.deepEqual(merged.visualAttempts?.map((item) => item.id), ["attempt-3", "attempt-5"]);
  const pending = { ...current, status: "pending" as const, visualAttempts: [] };
  assert.equal(mergeVisualCells([first, pending], "a")!.answerText, "PRIVATE_ANSWER_5");
});

test("failed and aborted attempts remain in chronological timeline and latest inline status", () => {
  const first = cell("a", [1]);
  const second = cell("c", [3, 4]);
  second.visualAttempts![0].status = "error";
  second.visualAttempts![0].errorMessage = "timeout";
  second.visualAttempts![1].status = "aborted";
  const merged = mergeVisualCells([second, first], "a")!;
  assert.deepEqual(merged.visualAttempts?.map((item) => item.status), ["completed", "error", "aborted"]);
  assert.equal(merged.status, "aborted");
  assert.equal(merged.answerText, "PRIVATE_ANSWER_4");
});

test("history lists one model per configuration and lightweight chronological rows for every attempt", () => {
  const run = record();
  const summary = summarizeRun(run);
  assert.deepEqual(summary.models.map((model) => model.id), ["a", "b"]);
  assert.deepEqual(summary.modelNames, ["Qwen · high", "Qwen · low"]);
  assert.deepEqual(summary.results.map((result) => result.modelId), ["a", "a", "a", "a", "b"]);
  assert.deepEqual(summary.results.slice(0, 4).map((result) => result.startedAt), [1, 3, 4, 5].map((time) => `2026-12-09T01:0${time}:00.000Z`));
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE_|attempt-|visualAttempts/);
  assert.equal(run.models.length, 3);
  assert.equal(run.results[0].visualAttempts?.length, 2);
});

test("rerun, save and replay extend the merged timeline without replacing sibling results", () => {
  const run = record();
  const newer = cell("a", [6]);
  let streamed: RunCellView[] = [run.results[0]];
  streamed = applyRunEvent(streamed, { type: "clear", caseId: "visual", modelId: "a" });
  streamed = applyRunEvent(streamed, { type: "result", result: newer });
  assert.deepEqual(mergeVisualCells([streamed[0], run.results[2]], "a")?.visualAttempts?.map((item) => item.id), ["attempt-1", "attempt-3", "attempt-4", "attempt-5", "attempt-6"]);
  const saved = mergeRunRecord(run, { models: [run.models[0]], targets: [run.request.targets![0]], results: [newer], replaceModelId: "a" });
  const replay = JSON.parse(JSON.stringify(saved)) as RunRecord;
  assert.equal(replay.models.length, 3);
  assert.equal(replay.results[2].answerText, run.results[2].answerText);
  const group = visualModelGroups(replay.models.map((model) => model.id), replay.request.targets!)[0];
  const merged = mergeVisualCells(replay.results.filter((result) => group.modelIds.includes(result.modelId)), group.id)!;
  assert.equal(merged.answerText, "PRIVATE_ANSWER_6");
  assert.equal(merged.visualAttempts?.length, 5);
});

test("timestamp ordering uses completion time when needed and keeps equal-time order stable", () => {
  const first = cell("a", [2]), second = cell("c", [1]);
  second.visualAttempts![0].completedAt = second.visualAttempts![0].startedAt;
  delete second.visualAttempts![0].startedAt;
  const undated = snapshotVisualAttempt(first, "undated");
  first.visualAttempts!.push(undated);
  const history = mergeVisualHistory(first, second);
  assert.deepEqual(history.map((item) => item.id), ["undated", "attempt-1", "attempt-2"]);
});
