import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { isOmlxProvider } from "../../../shared/modelCatalog";
import { buildManualOverrideParams, buildStartOverrideParams, resolveSceneThinkingBudgetRatio } from "../../../shared/thinkingBudget";
import { runChat, type RunChatOptions } from "./llmRunner";
import { resolveCaseTokenLimits, resolveOutputBudget, resolveThinkingBudget } from "./tokenBudget";

for (const kind of ["visual", "text"] as const) {
  test(`${kind}: the four model/case inheritance combinations apply independently to both limits`, () => {
    for (const field of ["contextWindow", "maxTokens"] as const) {
      for (const { model, caseValue, expected } of [
        { model: undefined, caseValue: undefined, expected: undefined },
        { model: undefined, caseValue: 131072, expected: 131072 },
        { model: 65536, caseValue: undefined, expected: 65536 },
        { model: 65536, caseValue: 131072, expected: 131072 },
      ]) {
        const resolved = resolveCaseTokenLimits({ kind, [field]: caseValue }, { [field]: model });
        assert.equal(resolved[field], expected);
      }
    }
  });
}

test("speed cases ignore case token limits and inherit only the model output limit", () => {
  assert.deepEqual(resolveCaseTokenLimits(
    { kind: "context-speed", contextWindow: 262144, maxTokens: 131072 },
    { contextWindow: 65536, maxTokens: 8192 },
  ), { maxTokens: 8192 });
});

test("no context override preserves the model output limit or engine default", () => {
  assert.equal(resolveOutputBudget({ maxTokens: 131072, estimatedPromptTokens: 224 }), 131072);
  assert.equal(resolveOutputBudget({ estimatedPromptTokens: 224 }), undefined);
});

test("context checks never supply an output limit when it was left unset", () => {
  assert.equal(resolveOutputBudget({ contextWindow: 262144, maxTokens: 131072, estimatedPromptTokens: 224 }), 131072);
  assert.equal(resolveOutputBudget({ contextWindow: 1024, estimatedPromptTokens: 224 }), undefined);
  assert.throws(() => resolveOutputBudget({ contextWindow: 1024, maxTokens: 900, estimatedPromptTokens: 224 }), /超过上下文窗口/);
  assert.throws(() => resolveOutputBudget({ contextWindow: 128, estimatedPromptTokens: 224 }), /已达到上下文窗口/);
});

test("runChat preserves inheritance and omission in real HTTP bodies, including retries", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push(JSON.parse(body));
    if (bodies.length === 1) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "stream_options not supported" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  }).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((err) => err ? reject(err) : resolve());
    server.closeAllConnections();
  }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const options: RunChatOptions = {
    model: {
      id: "test", name: "test", modelId: "test", preset: "custom", isLocal: false,
      baseUrl: `http://127.0.0.1:${address.port}/v1`, createdAt: new Date().toISOString(),
    },
    messages: [{ role: "user", content: "hello" }],
    maxTokens: 131072,
    contextWindow: 262144,
    reasoningEffort: "xhigh",
  };
  const result = await runChat(options);
  assert.equal(result.answerText, "ok");
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal(body.max_tokens, 131072);
    assert.equal(body.reasoning_effort, "xhigh");
    assert.equal(Object.hasOwn(body, "contextWindow"), false);
  }
  assert.equal(Object.hasOwn(bodies[1], "stream_options"), false);

  for (const { model, caseValue, expected } of [
    { model: undefined, caseValue: undefined, expected: undefined },
    { model: undefined, caseValue: 131072, expected: 131072 },
    { model: 65536, caseValue: undefined, expected: 65536 },
    { model: 65536, caseValue: 131072, expected: 131072 },
  ]) {
    const limits = resolveCaseTokenLimits(
      { kind: "visual", maxTokens: caseValue },
      { contextWindow: 262144, maxTokens: model },
    );
    await runChat({ ...options, ...limits });
    const sentBody: Record<string, unknown> = bodies[bodies.length - 1];
    assert.equal(sentBody.max_tokens, expected);
    assert.equal(Object.hasOwn(sentBody, "max_tokens"), expected != null);
  }
});

test("resolveThinkingBudget converts ratio to integer budget within [1, maxTokens - 1] and rejects invalid inputs", () => {
  assert.equal(resolveThinkingBudget({ maxTokens: 8192 }), undefined);
  assert.equal(resolveThinkingBudget({}), undefined);
  assert.equal(resolveThinkingBudget({ maxTokens: 8192, ratio: 0.5 }), 4096);
  assert.equal(resolveThinkingBudget({ maxTokens: 4096, ratio: 0.3 }), 1228);
  assert.equal(resolveThinkingBudget({ maxTokens: 10, ratio: 0.05 }), 1);
  assert.equal(resolveThinkingBudget({ maxTokens: 2, ratio: 0.9 }), 1);
  assert.equal(resolveThinkingBudget({ maxTokens: 1, ratio: 0.5 }), 1);

  assert.equal(resolveThinkingBudget({ ratio: 0.5 }), 32768);
  assert.equal(resolveThinkingBudget({ ratio: 0.3 }), 19660);
  assert.throws(() => resolveThinkingBudget({ maxTokens: 4096, ratio: 0 }), /1%～99%/);
  assert.throws(() => resolveThinkingBudget({ maxTokens: 4096, ratio: 1 }), /1%～99%/);
  assert.throws(() => resolveThinkingBudget({ maxTokens: 4096, ratio: -0.2 }), /1%～99%/);
  assert.throws(() => resolveThinkingBudget({ maxTokens: 4096, ratio: Number.NaN }), /1%～99%/);
});

test("isOmlxProvider requires an explicit oMLX preset and OpenAI-compatible protocol", () => {
  assert.equal(isOmlxProvider({ preset: "omlx", protocol: undefined }), true);
  assert.equal(isOmlxProvider({ preset: "omlx", protocol: "openai-completions" }), true);
  assert.equal(isOmlxProvider({ preset: "omlx", protocol: "anthropic-messages" }), false);
  assert.equal(isOmlxProvider({ preset: "custom", protocol: "openai-completions" }), false);
  assert.equal(isOmlxProvider({ preset: "custom", protocol: undefined }), false);
  assert.equal(isOmlxProvider({ preset: "strata", protocol: "openai-completions" }), false);
});

test("scene thinking budget is isolated from stale selection when the next scene has no oMLX", () => {
  assert.equal(resolveSceneThinkingBudgetRatio({ caseKind: "visual", sceneHasOmlx: true, selectedRatio: 0.5 }), 0.5);
  assert.equal(resolveSceneThinkingBudgetRatio({ caseKind: "visual", sceneHasOmlx: false, selectedRatio: 0.5 }), undefined);
  assert.equal(resolveSceneThinkingBudgetRatio({ caseKind: "text", sceneHasOmlx: true, selectedRatio: 0.5 }), undefined);

  assert.deepEqual(buildStartOverrideParams("visual", 0.5), { thinkingBudgetRatio: 0.5 });
  assert.equal(buildStartOverrideParams("visual", undefined), undefined);
  assert.equal(buildStartOverrideParams("text", 0.5), undefined);

  // 手动运行沿用场次快照；无 oMLX 的旧场次要显式清空，避免继承历史预算。
  assert.deepEqual(buildManualOverrideParams("visual", 0.5), { thinkingBudgetRatio: 0.5 });
  assert.deepEqual(buildManualOverrideParams("visual", undefined), {});
  assert.equal(buildManualOverrideParams("context-speed", 0.5), undefined);
});
