import assert from "node:assert/strict";
import test from "node:test";
import type { CaseModelRunResult, RunRecord } from "../../../shared/types";
import { applyRunEvent } from "../../../shared/runEvents";
import { buildVisualExportFile, toSvgDataUri } from "../../../shared/visualCode";
import { mergeVisualHistory, snapshotVisualAttempt, visualHistory } from "../../../shared/visualHistory";
import { mergeRunRecord } from "./runMerge";
import { summarizeRun } from "./runSummary";

function result(answer: string, modelId = "a", status: CaseModelRunResult["status"] = "completed"): CaseModelRunResult {
  return {
    caseId: "visual", modelId, modelName: modelId, status,
    thinkingText: `thinking-${answer}`, answerText: answer, rawContent: answer,
  };
}

function attempted(answer: string, id: string, modelId = "a"): CaseModelRunResult {
  const current = result(answer, modelId);
  return { ...current, visualAttempts: [snapshotVisualAttempt(current, id, "2026-12-09T01:00:00.000Z")] };
}

test("each streamed visual result remains available after clear and repeated delivery", () => {
  let cells = [result("", "a", "pending"), result("peer", "b")];
  const first = attempted("first", "1");
  cells = applyRunEvent(cells, { type: "result", result: first });
  cells = applyRunEvent(cells, { type: "clear", caseId: "visual", modelId: "a" });
  assert.equal(cells[0].answerText, "");
  assert.equal(cells[0].visualAttempts?.[0].answerText, "first");
  const second = attempted("second", "2");
  second.visualAttempts = [...first.visualAttempts!, ...second.visualAttempts!];
  cells = applyRunEvent(cells, { type: "result", result: second });
  cells = applyRunEvent(cells, { type: "result", result: second });
  assert.equal(cells[0].answerText, "second");
  assert.deepEqual(cells[0].visualAttempts?.map((item) => item.answerText), ["first", "second"]);
  assert.equal(cells[1].visualAttempts, undefined);
  assert.equal(cells[1].answerText, "peer");
});

test("reruns preserve legacy output, earlier attempts and model labels through save/replay", () => {
  const existing: RunRecord = {
    id: "history", createdAt: "2026-12-09T00:00:00.000Z", status: "completed",
    request: { caseIds: ["visual"], modelIds: ["a", "b"], executionMode: "manual", warmup: false, repeatCount: 1 },
    cases: [{ id: "visual", title: "画面", kind: "visual", renderMode: "html" }],
    models: [{ id: "a", name: "a", isLocal: false }, { id: "b", name: "b", isLocal: false }],
    results: [result("legacy"), result("peer", "b")],
  };
  let merged = mergeRunRecord(existing, {
    models: [{ id: "a-high", name: "a-high", isLocal: false }],
    results: [attempted("rerun", "new-1", "a-high")], replaceModelId: "a",
  });
  merged = mergeRunRecord(merged, {
    models: [{ id: "a-high", name: "a-high", isLocal: false }],
    results: [attempted("rerun-again", "new-2", "a-high")],
  });
  const replay = JSON.parse(JSON.stringify(merged)) as RunRecord;
  assert.equal(replay.results[0].answerText, "rerun-again");
  assert.deepEqual(replay.results[0].visualAttempts?.map((item) => [item.modelName, item.answerText]), [
    ["a", "legacy"], ["a-high", "rerun"], ["a-high", "rerun-again"],
  ]);
  assert.equal(replay.results[0].visualAttempts?.[0].startedAt, undefined);
  assert.equal(replay.results[0].visualAttempts?.[1].startedAt, "2026-12-09T01:00:00.000Z");
  assert.equal(replay.results[1].answerText, "peer");
  assert.equal(existing.results[0].visualAttempts, undefined);
  assert.doesNotMatch(JSON.stringify(summarizeRun(replay)), /legacy|rerun|thinking-/);
});

test("failed and stopped attempts retain partial output without changing earlier stages", () => {
  const original = result("complete");
  original.stages = [{ title: "生成", task: "构图", kind: "generation", status: "completed", thinkingText: "", answerText: "stage", code: "<svg/>" }];
  const first = snapshotVisualAttempt(original, "1");
  original.stages[0].code = "mutated";
  assert.equal(first.stages?.[0].code, "<svg/>");
  const failed = { ...result("partial-error", "a", "error"), errorMessage: "timeout" };
  const stopped = result("partial-abort", "a", "aborted");
  const previous = { ...original, visualAttempts: [first, snapshotVisualAttempt(failed, "2")] };
  const next = { ...stopped, visualAttempts: [snapshotVisualAttempt(stopped, "3")] };
  const history = mergeVisualHistory(previous, next);
  assert.deepEqual(history.map((item) => item.status), ["completed", "error", "aborted"]);
  assert.equal(history[1].errorMessage, "timeout");
  assert.equal(history[2].answerText, "partial-abort");
  assert.deepEqual(visualHistory(result("", "a", "pending")), []);
});

test("toSvgDataUri injects default XML namespace when omitted while preserving existing xmlns", () => {
  const withoutNs = decodeURIComponent(toSvgDataUri('<svg viewBox="0 0 800 500"><circle r="10"/></svg>').split(",")[1]);
  assert.equal(withoutNs, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><circle r="10"/></svg>');

  const withXlinkOnly = decodeURIComponent(toSvgDataUri('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><rect/></svg>').split(",")[1]);
  assert.equal(withXlinkOnly, '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><rect/></svg>');

  const withNs = decodeURIComponent(toSvgDataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>').split(",")[1]);
  assert.equal(withNs, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>');
});

test("buildVisualExportFile produces standalone svg/html files for html, svg, and 3d modes", () => {
  const fixedDate = new Date("2026-12-11T00:05:06.000Z");

  const svgExport = buildVisualExportFile('<svg viewBox="0 0 10 10"><rect/></svg>', "svg", 'Model/A:1 "test"', fixedDate);
  assert.equal(svgExport.fileName, 'Model-A-1 -test--2026-12-11-00-05-06.svg');
  assert.equal(svgExport.mimeType, "image/svg+xml;charset=utf-8");
  assert.equal(svgExport.content, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect/></svg>');

  const htmlDoc = "<!doctype html><html><body><div>ok</div></body></html>";
  const htmlExport = buildVisualExportFile(htmlDoc, "html", "oMLX · Qwen", fixedDate);
  assert.equal(htmlExport.fileName, "oMLX · Qwen-2026-12-11-00-05-06.html");
  assert.equal(htmlExport.mimeType, "text/html;charset=utf-8");
  assert.equal(htmlExport.content, htmlDoc);

  const threeDExport = buildVisualExportFile("<style>body{margin:0}</style><div>3D</div>", "3d", "ThreeScene", fixedDate);
  assert.equal(threeDExport.fileName, "ThreeScene-2026-12-11-00-05-06.html");
  assert.equal(threeDExport.mimeType, "text/html;charset=utf-8");
  assert.equal(threeDExport.content, '<!doctype html><html><head><meta charset="utf-8"></head><body><style>body{margin:0}</style><div>3D</div></body></html>');
});
