import assert from "node:assert/strict";
import test from "node:test";
import type { VisualRunAttempt } from "../../../shared/types";
import { groupVisualAttempts } from "../../../shared/visualHistory";
import {
  filterGroupVersionIds,
  pickInitialComparisonIds,
  selectedVisualVersions,
  visualVersionLabels,
} from "../../../shared/visualVersions";

function attempt(id: string, minute: number, parent?: string): VisualRunAttempt {
  return {
    id,
    modelName: "model",
    status: "completed",
    thinkingText: "",
    answerText: id,
    rawContent: "",
    startedAt: new Date(Date.UTC(2026, 11, 16, 0, minute)).toISOString(),
    visualRetry: parent ? { sourceAttemptId: parent, steps: [{ reason: "poor-result", createdAt: "" }] } : undefined,
  };
}

test("version comparison never crosses into other runs when a run has no retries", () => {
  const groups = groupVisualAttempts([
    attempt("run1", 1),
    attempt("run2", 2),
    attempt("run1-retry1", 10, "run1"),
  ]);
  const [retriedRun, singleRun] = groups;

  assert.equal(retriedRun.versions.length, 2);
  assert.equal(singleRun.versions.length, 1);

  // Single-run group must not fall back to another run's versions.
  assert.equal(pickInitialComparisonIds(singleRun, null), null);
  assert.equal(pickInitialComparisonIds(singleRun, "run1"), null);

  // Retried group compares latest against its own prior version.
  assert.deepEqual(pickInitialComparisonIds(retriedRun, null), ["run1-retry1", "run1"]);
});

test("multi-retry group honors selected prior version and filters out foreign run IDs", () => {
  const groups = groupVisualAttempts([
    attempt("run1", 1),
    attempt("run2", 2),
    attempt("run1-retry1", 3, "run1"),
    attempt("run1-retry2", 4, "run1-retry1"),
  ]);
  const [retriedRun] = groups;

  assert.deepEqual(pickInitialComparisonIds(retriedRun, "run1"), ["run1-retry2", "run1"]);
  assert.deepEqual(
    filterGroupVersionIds(retriedRun, ["run1-retry2", "run2", "run1", "run1-retry1", "run1-retry2"]),
    ["run1-retry2", "run1", "run1-retry1"],
  );
  assert.deepEqual(
    selectedVisualVersions(retriedRun.versions, ["run1-retry2", "run2", "run1"]).map((v) => v.id),
    ["run1-retry2", "run1"],
  );
});

test("single-run version labels omit cross-run prefix", () => {
  const groups = groupVisualAttempts([
    attempt("run1", 1),
    attempt("run2", 2),
    attempt("run1-retry1", 10, "run1"),
  ]);
  const labels = visualVersionLabels(groups[0].versions);

  assert.equal(labels.get("run1"), "初始版本");
  assert.equal(labels.get("run1-retry1"), "第 1 次重试 · 效果不好");
  assert.equal(labels.has("run2"), false);
});
