import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { warmupModel, runChat } from "./llmRunner";
import { buildChatRequest } from "./protocols";
import { toProviders } from "./storage";

test("buildChatRequest omits temperature when unset across all protocols", () => {
  for (const [protocol, maxTokens] of [
    ["openai-completions", undefined],
    ["openai-responses", undefined],
    ["anthropic-messages", 4096],
    ["gemini", undefined],
  ] as const) {
    const { body } = buildChatRequest({
      protocol,
      baseUrl: "http://127.0.0.1:8000/v1",
      modelId: "test-model",
      messages: [{ role: "user", content: "hello" }],
      maxTokens,
      stream: true,
    });
    assert.equal(Object.hasOwn(body, "temperature"), false, `${protocol} should omit top-level temperature`);
    if (protocol === "gemini") {
      const genConfig = body.generationConfig as Record<string, unknown>;
      assert.equal(Object.hasOwn(genConfig, "temperature"), false, "gemini generationConfig should omit temperature");
    }
  }
});

test("buildChatRequest handles reasoningOff across OpenAI-compatible, OpenAI, DeepSeek, Responses, Anthropic, and Gemini", () => {
  const localOff = buildChatRequest({
    protocol: "openai-completions",
    baseUrl: "http://127.0.0.1:8000/v1",
    modelId: "Qwen4-35B-A3B-4bit",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    reasoningOff: true,
  }).body;
  assert.equal(localOff.reasoning_effort, "off");
  assert.equal(Object.hasOwn(localOff, "thinking"), false);

  const openaiOff = buildChatRequest({
    protocol: "openai-completions",
    baseUrl: "https://api.openai.com/v1",
    modelId: "gpt-5.2",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    reasoningOff: true,
    reasoningEffort: "off",
  }).body;
  assert.equal(openaiOff.reasoning_effort, "none");

  const deepseekOff = buildChatRequest({
    protocol: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    modelId: "deepseek-chat",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    reasoningOff: true,
    reasoningEffort: "off",
  }).body;
  assert.deepEqual(deepseekOff.thinking, { type: "disabled" });
  assert.equal(Object.hasOwn(deepseekOff, "reasoning_effort"), false);

  const responsesOff = buildChatRequest({
    protocol: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    modelId: "gpt-5.2",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    reasoningOff: true,
  }).body;
  assert.deepEqual(responsesOff.reasoning, { effort: "none" });

  const anthropicOff = buildChatRequest({
    protocol: "anthropic-messages",
    baseUrl: "https://api.anthropic.com",
    modelId: "claude-sonnet-4-6",
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 4096,
    stream: true,
    reasoningOff: true,
  }).body;
  assert.deepEqual(anthropicOff.thinking, { type: "disabled" });

  const geminiOff = buildChatRequest({
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    modelId: "gemini-2.5-flash",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    reasoningOff: true,
  }).body;
  assert.deepEqual((geminiOff.generationConfig as Record<string, unknown>).thinkingConfig, { thinkingBudget: 0 });
});

test("warmupModel and runChat omit temperature and send reasoning_effort off over HTTP", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    bodies.push(JSON.parse(raw));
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

  const model = {
    id: "local-omlx",
    name: "oMLX",
    preset: "custom" as const,
    isLocal: true,
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    modelId: "Qwen4-35B-A3B-4bit",
    createdAt: new Date().toISOString(),
  };

  await warmupModel(model);
  await runChat({
    model,
    messages: [{ role: "user", content: "hi" }],
    reasoningOff: true,
  });

  assert.equal(bodies.length, 2);
  assert.equal(Object.hasOwn(bodies[0], "temperature"), false);
  assert.equal(bodies[0].max_tokens, 1);
  assert.equal(Object.hasOwn(bodies[1], "temperature"), false);
  assert.equal(bodies[1].reasoning_effort, "off");
});

test("toProviders strips legacy hardcoded temperature 0.3 while keeping explicit overrides", () => {
  const { providers, changed } = toProviders([
    {
      id: "legacy",
      name: "oMLX",
      baseUrl: "http://127.0.0.1:8000/v1",
      defaultParams: { temperature: 0.3, timeoutSec: 0 },
    },
    {
      id: "custom",
      name: "Custom",
      baseUrl: "http://127.0.0.1:9000/v1",
      defaultParams: { temperature: 0.7, timeoutSec: 0 },
    },
  ]);

  assert.equal(changed, true);
  assert.equal(providers[0].defaultParams?.temperature, undefined);
  assert.equal(providers[1].defaultParams?.temperature, 0.7);
});
