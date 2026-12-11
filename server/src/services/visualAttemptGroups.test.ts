import assert from "node:assert/strict";
import test from "node:test";
import type { VisualRunAttempt } from "../../../shared/types";
import { groupVisualAttempts } from "../../../shared/visualHistory";

function attempt(id: string, minute: number, parent?: string): VisualRunAttempt {
  return { id, modelName: "model", status: "completed", thinkingText: "", answerText: id, rawContent: "",
    startedAt: new Date(Date.UTC(2026, 11, 11, 0, minute)).toISOString(),
    visualRetry: parent ? { sourceAttemptId: parent, steps: [{ reason: "poor-result", createdAt: "" }] } : undefined };
}

test("retries update one original card and preserve chronological versions after replay", () => {
  const history = [attempt("original", 0), attempt("retry1", 1, "original"), attempt("retry2", 2, "retry1")];
  const groups = groupVisualAttempts(JSON.parse(JSON.stringify(history)));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, "original");
  assert.equal(groups[0].latest.id, "retry2");
  assert.deepEqual(groups[0].versions.map((item) => item.id), ["original", "retry1", "retry2"]);
  assert.equal(history.length, 3);
});

test("independent runs remain separate and a retry of an older version stays in its original card", () => {
  const groups = groupVisualAttempts([attempt("run2", 2), attempt("retry", 4, "run1"), attempt("run1", 0), attempt("branch", 5, "run1")]);
  assert.deepEqual(groups.map((group) => group.id), ["run1", "run2"]);
  assert.equal(groups[0].latest.id, "branch");
  assert.deepEqual(groups[0].versions.map((item) => item.id), ["run1", "retry", "branch"]);
  assert.equal(groups[1].latest.id, "run2");
});

test("old undated results and failed retry versions remain accessible", () => {
  const original = { ...attempt("legacy", 0), startedAt: undefined };
  const failed = { ...attempt("failed", 1, "legacy"), status: "error" as const, errorMessage: "offline", answerText: "" };
  const groups = groupVisualAttempts([failed, original]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].latest.status, "error");
  assert.equal(groups[0].versions[0].answerText, "legacy");
});

test("missing ancestors and cyclic imported histories do not hang or lose versions", () => {
  const missing = groupVisualAttempts([attempt("a", 0, "missing"), attempt("b", 1, "a")]);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].versions.length, 2);
  const cyclic = groupVisualAttempts([attempt("a", 0, "b"), attempt("b", 1, "a")]);
  assert.equal(cyclic.length, 1);
  assert.equal(cyclic[0].versions.length, 2);
});
