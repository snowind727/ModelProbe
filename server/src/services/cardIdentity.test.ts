import assert from "node:assert/strict";
import test from "node:test";
import type { CaseModelRunResult, RunRecord, RunTarget } from "../../../shared/types";
import { runTargetKey } from "../../../shared/runTargets";
import { applyRunEvent } from "../../../shared/runEvents";
import { snapshotVisualAttempt } from "../../../shared/visualHistory";
import { mergeRunRecord } from "./runMerge";

const original: RunTarget = { providerId: "provider", modelId: "model", reasoningEffort: "high", label: "Model · high" };
const duplicate: RunTarget = { ...original, cardId: "card-second" };

function result(target: RunTarget, answer: string): CaseModelRunResult {
  const cell: CaseModelRunResult = {
    caseId: "visual", modelId: runTargetKey(target), modelName: target.label!, status: "completed",
    thinkingText: "", answerText: answer, rawContent: answer,
  };
  return { ...cell, visualAttempts: [snapshotVisualAttempt(cell, answer)] };
}

function record(): RunRecord {
  return {
    id: "history", createdAt: "2026-12-09T00:00:00.000Z", status: "completed",
    request: { caseIds: ["visual"], targets: [original], executionMode: "sequential", warmup: false, repeatCount: 1 },
    cases: [{ id: "visual", title: "画面", kind: "visual", renderMode: "html" }],
    models: [{ id: runTargetKey(original), name: original.label!, isLocal: false }],
    results: [result(original, "original")],
  };
}

test("adding the same model and effort creates an independent card in saved history", () => {
  const existing = record();
  const merged = mergeRunRecord(existing, {
    models: [{ id: runTargetKey(duplicate), name: duplicate.label!, isLocal: false }],
    targets: [duplicate], results: [result(duplicate, "added")],
  });
  assert.deepEqual(merged.results.map((item) => [item.modelId, item.answerText]), [
    ["provider::model::high", "original"], ["card-second", "added"],
  ]);
  assert.equal(existing.models.length, 1);
  // Neither a local hide nor a different display order is part of a run patch.
  const replay: RunRecord = JSON.parse(JSON.stringify(merged));
  assert.deepEqual(replay.request.targets?.map(runTargetKey), replay.models.map((item) => item.id));
  assert.deepEqual(replay.results.map((item) => [item.modelId, item.answerText, item.visualAttempts?.[0].id]), [
    ["provider::model::high", "original", "original"], ["card-second", "added", "added"],
  ]);
});

test("changing an added card's configuration retains its identity and history without replacing the original", () => {
  let saved = mergeRunRecord(record(), {
    models: [{ id: runTargetKey(duplicate), name: duplicate.label!, isLocal: false }],
    targets: [duplicate], results: [result(duplicate, "added")],
  });
  const changed = { ...duplicate, modelId: "other-model", reasoningEffort: "low", label: "Other · low" };
  saved = mergeRunRecord(saved, {
    models: [{ id: runTargetKey(changed), name: changed.label, isLocal: false }],
    targets: [changed], results: [result(changed, "rerun")], replaceModelId: "card-second",
  });
  assert.equal(saved.results[0].answerText, "original");
  assert.equal(saved.results[1].modelId, "card-second");
  assert.deepEqual(saved.results[1].visualAttempts?.map((item) => item.answerText), ["added", "rerun"]);
  assert.equal(saved.request.targets?.[1].modelId, "other-model");
  assert.equal(saved.request.targets?.[0].modelId, "model");
});

test("streaming events for duplicate-model cards update only the selected card", () => {
  const initial = [result(original, "original"), result(duplicate, "added")];
  let cells = applyRunEvent(initial, { type: "clear", caseId: "visual", modelId: "card-second" });
  cells = applyRunEvent(cells, { type: "delta", caseId: "visual", modelId: "card-second", channel: "answer", text: "new output" });
  cells = applyRunEvent(cells, { type: "result", result: result(duplicate, "rerun") });
  assert.deepEqual(cells[0], initial[0]);
  assert.equal(cells[1].answerText, "rerun");
  assert.deepEqual(cells[1].visualAttempts?.map((item) => item.answerText), ["added", "rerun"]);
});
