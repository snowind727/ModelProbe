import assert from "node:assert/strict";
import { once } from "node:events";
import { classifyVisualRuntimeError } from "../../../shared/visualRetry";
import http from "node:http";
import test from "node:test";
import type { CaseModelRunResult, RunRecord, TestCase, VisualRunAttempt } from "../../../shared/types";
import { snapshotVisualAttempt, visualHistory } from "../../../shared/visualHistory";
import { applyRunEvent } from "../../../shared/runEvents";
import { prepareVisualRetry, parseVisualRetry, runVisualRetry } from "./visualRetry";
import { averageMetrics, type RunChatOptions } from "./llmRunner";
import { mergeRunRecord } from "./runMerge";

const html = (version: number) => `<!doctype html><html><body><p>v${version}</p></body></html>`;
const originalMessages: TestCase["messages"] = [{ role: "system", content: "单文件约束" }, { role: "user", content: "原始题面" }];
const testCase: TestCase = { id: "visual", title: "画面", description: "", kind: "visual", renderMode: "html", autoSplit: true,
  messages: [{ role: "user", content: "后来修改的题面" }] };
const result = (answer = html(1)): CaseModelRunResult => ({ caseId: "visual", modelId: "a", modelName: "a", status: "completed",
  thinkingText: "PRIVATE_THINKING", answerText: answer, rawContent: answer, originalMessages });
const source = (): VisualRunAttempt => snapshotVisualAttempt(result(), "original", "2026-12-11T00:00:00Z");
const destination = { providerId: "fake", modelId: "fake", endpointFingerprint: "a".repeat(64) };

test("retry sends the prompt, code and fixed diagnostics while keeping error details local", () => {
  const previous = source();
  previous.errorMessage = "HTTP 401: upstream detail PRIVATE_UPSTREAM_DETAIL";
  const diagnostics = [
    classifyVisualRuntimeError("脚本加载失败: https://internal.example.invalid/script.js?signature=PRIVATE_URL_VALUE"),
    classifyVisualRuntimeError("PRIVATE_PAGE_VALUE is not defined"),
  ];
  const request = parseVisualRetry({
    sourceAttemptId: "original", reason: "runtime-error", details: " 修复报错 ", diagnostics, destination,
    runtimeErrors: ["PRIVATE_LEGACY_ERROR"],
  });
  const prepared = prepareVisualRetry(testCase, previous, [previous], request);
  assert.deepEqual(prepared.messages.slice(0, 2), originalMessages);
  assert.deepEqual(prepared.messages[2], { role: "assistant", content: html(1) });
  assert.match(prepared.messages.at(-1)!.content, /代码运行失败/);
  assert.match(prepared.messages.at(-1)!.content, /脚本加载失败、访问了未定义的变量或对象/);
  assert.match(prepared.messages.at(-1)!.content, /HTTP 401/);
  assert.match(prepared.messages.at(-1)!.content, /修复报错/);
  assert.doesNotMatch(JSON.stringify(prepared.messages), /PRIVATE_|internal\.example\.invalid|后来修改的题面/);
  assert.doesNotMatch(JSON.stringify(prepared.metadata), /PRIVATE_/);
  assert.equal(prepared.metadata.steps.length, 1);
  assert.equal(previous.visualRetry, undefined);
});

test("retry lineage survives streaming, merge and replay, and branches from the selected attempt", () => {
  const original = source();
  const first = prepareVisualRetry(testCase, original, [original], { sourceAttemptId: original.id, reason: "runtime-error" });
  first.metadata.steps[0].runtimeErrors = ["PRIVATE_LEGACY_ERROR"];
  first.metadata.steps[0].details = "EARLIER_USER_NOTE";
  const repaired = { ...result(html(2)), visualRetry: first.metadata };
  const attempt = snapshotVisualAttempt(repaired, "repair-1", "2026-12-11T00:01:00Z");
  const next = prepareVisualRetry(testCase, attempt, [original, attempt], { sourceAttemptId: attempt.id, reason: "poor-result", details: "房间太黑" });
  assert.deepEqual(next.metadata.steps.map((step) => step.reason), ["runtime-error", "poor-result"]);
  assert.equal(next.messages[2].content, html(2));
  assert.match(next.messages.at(-1)!.content, /房间太黑/);
  assert.doesNotMatch(next.messages.at(-1)!.content, /PRIVATE_LEGACY_ERROR|EARLIER_USER_NOTE/);
  assert.equal(next.metadata.steps[0].runtimeErrors, undefined);
  assert.equal(next.metadata.steps[0].details, "EARLIER_USER_NOTE");
  assert.equal(first.metadata.steps.length, 1);

  const second = snapshotVisualAttempt({ ...result(html(3)), visualRetry: next.metadata }, "repair-2", "2026-12-11T00:02:00Z");
  let cells = [{ ...result(), visualAttempts: [original] }];
  cells = applyRunEvent(cells, { type: "result", result: { ...repaired, visualAttempts: [attempt] } }) as typeof cells;
  cells = applyRunEvent(cells, { type: "result", result: { ...result(html(3)), visualRetry: next.metadata, visualAttempts: [second] } }) as typeof cells;
  const record: RunRecord = { id: "retry-history", createdAt: "", status: "completed",
    request: { caseIds: ["visual"], executionMode: "manual", warmup: false, repeatCount: 1 },
    cases: [{ id: "visual", title: "画面", kind: "visual" }], models: [{ id: "a", name: "a", isLocal: false }], results: [{ ...result(), visualAttempts: [original] }] };
  const merged = mergeRunRecord(record, { models: record.models, results: cells });
  const replay = JSON.parse(JSON.stringify(merged)) as RunRecord;
  const history = visualHistory(replay.results[0]);
  assert.deepEqual(history.map((item) => item.visualRetry?.steps.length ?? 0), [0, 1, 2]);
  assert.equal(history[2].visualRetry?.steps[1].details, "房间太黑");
  const branch = prepareVisualRetry(testCase, history[0], history, { sourceAttemptId: original.id, reason: "other-error" });
  assert.equal(branch.metadata.steps.length, 1);
  assert.equal(branch.messages[2].content, html(1));
});

test("a failed retry retains the chosen stage's artifact for the next retry", () => {
  const original = source();
  original.stages = [1, 2].map((n) => ({ title: `阶段 ${n}`, task: "", kind: "generation", status: "completed",
    thinkingText: "", answerText: html(n), code: html(n) }));
  const first = prepareVisualRetry(testCase, original, [original], { sourceAttemptId: original.id, stageIndex: 0, reason: "runtime-error" });
  assert.equal(first.messages[2].content, html(1));
  const failed = snapshotVisualAttempt({ ...result(""), status: "error", errorMessage: "service unavailable", visualRetry: first.metadata }, "failed");
  const next = prepareVisualRetry(testCase, failed, [original, failed], { sourceAttemptId: failed.id, reason: "other-error" });
  assert.equal(next.messages[2].content, html(1));
  assert.match(next.messages.at(-1)!.content, /上次运行发生异常/);
  assert.doesNotMatch(next.messages.at(-1)!.content, /service unavailable/);
  assert.equal(next.metadata.steps.length, 2);
  const empty = source(); empty.answerText = "";
  const withoutCode = prepareVisualRetry(testCase, empty, [empty], { sourceAttemptId: empty.id, reason: "other-error" });
  assert.equal(withoutCode.messages.filter((message) => message.role === "assistant").length, 0);
  assert.match(withoutCode.messages.at(-1)!.content, /此前未返回可用代码/);
});

test("snapshot clones retry details and rejects invalid requests and stages", () => {
  const previous = source();
  const first = prepareVisualRetry(testCase, previous, [previous], { sourceAttemptId: previous.id, reason: "runtime-error", diagnostics: ["runtime"] });
  const current = { ...result(), visualRetry: first.metadata };
  const copy = snapshotVisualAttempt(current, "copy");
  current.visualRetry.steps[0].diagnostics!.push("reference");
  current.originalMessages![0].content = "mutated";
  assert.deepEqual(copy.visualRetry?.steps[0].diagnostics, ["runtime"]);
  assert.equal(copy.originalMessages?.[0].content, "单文件约束");
  current.originalMessages![0].content = "单文件约束";
  const valid = { sourceAttemptId: "id", reason: "poor-result", destination };
  for (const invalid of [
    null, {}, { ...valid, reason: "unknown" }, { ...valid, reason: "__proto__" }, { ...valid, destination: undefined },
    { ...valid, details: "x".repeat(4001) }, { ...valid, diagnostics: [5] }, { ...valid, diagnostics: ["PRIVATE_ERROR"] },
    { ...valid, stageIndex: -1 },
  ]) assert.throws(() => parseVisualRetry(invalid));
  assert.throws(() => prepareVisualRetry(testCase, previous, [previous], { sourceAttemptId: previous.id, reason: "poor-result", stageIndex: 99 }), /阶段不存在/);
  assert.throws(() => prepareVisualRetry({ ...testCase, kind: "text" }, previous, [previous], { sourceAttemptId: previous.id, reason: "poor-result" }), /画面用例/);
});

test("a retry uses one streamed model request even for a planned case", async (t) => {
  const requests: Record<string, unknown>[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: html(2) }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`);
  });
  server.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const previous = source();
  const prepared = prepareVisualRetry(testCase, previous, [previous], { sourceAttemptId: previous.id, reason: "poor-result" });
  const options: RunChatOptions = { model: { id: "fake", name: "fake", preset: "custom", isLocal: false,
    baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: "fake", createdAt: "" }, messages: prepared.messages, maxTokens: 8192 };
  const output = await runVisualRetry({ ...options, mode: "html" });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].messages, prepared.messages);
  assert.equal(output.answerText, html(2));
  await assert.rejects(runVisualRetry({ ...options, mode: "html", runner: async () => ({ answerText: "<html><body>unfinished", thinkingText: "", rawContent: "", metrics: averageMetrics([]) }) }), /未返回完整/);
});
