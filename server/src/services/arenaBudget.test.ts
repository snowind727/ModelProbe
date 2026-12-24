import assert from "node:assert/strict";
import test from "node:test";
import {
  arenaBudgetReducer,
  buildManualOverrideParams,
  initialArenaBudgetState,
  type ArenaBudgetAction,
  type ArenaBudgetState,
} from "../../../shared/thinkingBudget";

function apply(state: ArenaBudgetState, ...actions: ArenaBudgetAction[]): ArenaBudgetState {
  return actions.reduce(arenaBudgetReducer, state);
}

test("switching cases keeps the existing run snapshot isolated from the pending selection", () => {
  // 用例 A 设置 50% 并开始评测。
  let state = apply(
    initialArenaBudgetState,
    { type: "select-case", caseId: "case-a" },
    { type: "change-pending", ratio: 0.5 },
    { type: "start-run", caseKind: "visual", sceneHasOmlx: true },
  );
  assert.equal(state.pendingRatio, 0.5);
  assert.equal(state.runRatio, 0.5);

  // 切换到用例 B 并设置 30%：旧评测 A 的快照不能被覆盖。
  state = apply(
    state,
    { type: "select-case", caseId: "case-b" },
    { type: "change-pending", ratio: 0.3 },
  );
  assert.equal(state.selectedCaseId, "case-b");
  assert.equal(state.pendingRatio, 0.3);
  assert.equal(state.runRatio, 0.5);

  // 下方 A 的单卡重跑 / 手动运行 / 追加模型 / 视觉重试均走 manual-run，沿用 A 的 50%。
  const manual = arenaBudgetReducer(state, { type: "manual-run", caseKind: "visual", sceneHasOmlx: true });
  assert.equal(manual.runRatio, 0.5);
  assert.equal(manual.pendingRatio, 0.3);
  assert.equal(manual.selectedCaseId, "case-b");
  assert.deepEqual(buildManualOverrideParams("visual", manual.runRatio), { thinkingBudgetRatio: 0.5 });

  // 切回 A：待评测选择重置，但已有评测的 50% 快照依然保留。
  const backToA = arenaBudgetReducer(manual, { type: "select-case", caseId: "case-a" });
  assert.equal(backToA.pendingRatio, undefined);
  assert.equal(backToA.runRatio, 0.5);
});

test("repeated click on the selected case does not reset the pending budget", () => {
  const selected = apply(
    initialArenaBudgetState,
    { type: "select-case", caseId: "case-a" },
    { type: "change-pending", ratio: 0.7 },
  );
  const repeated = arenaBudgetReducer(selected, { type: "select-case", caseId: "case-a" });
  assert.equal(repeated, selected);
  assert.equal(repeated.pendingRatio, 0.7);

  const switched = arenaBudgetReducer(repeated, { type: "select-case", caseId: "case-b" });
  assert.equal(switched.pendingRatio, undefined);
  assert.equal(switched.runRatio, undefined);
});

test("replay restores the historical run budget without being affected by later case switches", () => {
  let state = apply(initialArenaBudgetState, {
    type: "replay",
    caseId: "case-a",
    caseKind: "visual",
    ratio: 0.8,
  });
  assert.equal(state.selectedCaseId, "case-a");
  assert.equal(state.pendingRatio, 0.8);
  assert.equal(state.runRatio, 0.8);

  state = apply(
    state,
    { type: "select-case", caseId: "case-b" },
    { type: "change-pending", ratio: 0.2 },
  );
  const retry = arenaBudgetReducer(state, { type: "manual-run", caseKind: "visual", sceneHasOmlx: true });
  assert.equal(retry.runRatio, 0.8);
  assert.equal(retry.pendingRatio, 0.2);
});

test("manual runs inherit the run snapshot and clear it when the scene no longer has oMLX", () => {
  let state = apply(
    initialArenaBudgetState,
    { type: "select-case", caseId: "case-a" },
    { type: "change-pending", ratio: 0.5 },
    { type: "start-run", caseKind: "visual", sceneHasOmlx: true },
  );
  state = arenaBudgetReducer(state, { type: "manual-run", caseKind: "visual", sceneHasOmlx: false });
  assert.equal(state.runRatio, undefined);
  assert.equal(state.pendingRatio, 0.5);

  // 非画面场次开始与手动运行都不携带预算。
  const text = apply(
    initialArenaBudgetState,
    { type: "select-case", caseId: "case-text" },
    { type: "change-pending", ratio: 0.5 },
    { type: "start-run", caseKind: "text", sceneHasOmlx: true },
    { type: "manual-run", caseKind: "text", sceneHasOmlx: true },
  );
  assert.equal(text.pendingRatio, undefined);
  assert.equal(text.runRatio, undefined);
});
