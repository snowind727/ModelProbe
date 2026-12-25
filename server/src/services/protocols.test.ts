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

test("toProviders keeps explicit presets and does not infer oMLX from name or port 8000", () => {
  const { providers } = toProviders([
    {
      id: "legacy-omlx",
      name: "oMLX",
      baseUrl: "http://127.0.0.1:8000/v1",
    },
    {
      id: "explicit-omlx",
      name: "Renamed",
      preset: "omlx",
      baseUrl: "http://127.0.0.1:9000/v1",
    },
    {
      id: "legacy-strata",
      name: "Strata",
      baseUrl: "http://127.0.0.1:47831/v1",
    },
  ]);

  assert.equal(providers[0].preset, "custom");
  assert.equal(providers[0].isLocal, true);
  assert.equal(providers[1].preset, "omlx");
  assert.equal(providers[2].preset, "strata");
});

test("toProviders infers isLocal from legacy base URLs while keeping explicit isLocal values", () => {
  const { providers } = toProviders([
    { id: "loopback", name: "A", baseUrl: "http://127.0.0.1:9000/v1" },
    { id: "localhost", name: "B", baseUrl: "http://localhost:9000/v1" },
    { id: "lan", name: "C", baseUrl: "http://192.168.1.20:9000/v1" },
    { id: "local-domain", name: "D", baseUrl: "http://box.local:9000/v1" },
    { id: "cloud", name: "E", baseUrl: "https://api.example.invalid/v1" },
    { id: "explicit-cloud", name: "F", isLocal: false, preset: "omlx", baseUrl: "http://127.0.0.1:8000/v1" },
    { id: "explicit-local", name: "G", isLocal: true, baseUrl: "https://gateway.example.invalid/v1" },
    { id: "preset-independent", name: "H", preset: "omlx", baseUrl: "https://remote.example.invalid/v1" },
    { id: "preset-local", name: "I", preset: "custom", baseUrl: "http://10.0.0.8:9000/v1" },
  ]);

  assert.deepEqual(
    providers.map((item) => [item.id, item.isLocal, item.preset]),
    [
      ["loopback", true, "custom"],
      ["localhost", true, "custom"],
      ["lan", true, "custom"],
      ["local-domain", true, "custom"],
      ["cloud", false, "custom"],
      ["explicit-cloud", false, "omlx"],
      ["explicit-local", true, "custom"],
      ["preset-independent", false, "omlx"],
      ["preset-local", true, "custom"],
    ],
  );
});

test("buildChatRequest sets top-level thinking_budget on openai-completions unless reasoningOff", () => {
  const withBudget = buildChatRequest({
    protocol: "openai-completions",
    baseUrl: "http://127.0.0.1:8000/v1",
    modelId: "Muse-Glimmer-1.5-30B-INT4-Q4_K",
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 16384,
    stream: true,
    reasoningEffort: "high",
    thinkingBudget: 8192,
  }).body;
  assert.equal(withBudget.thinking_budget, 8192);
  assert.equal(Object.hasOwn(withBudget, "extra_body"), false);
  assert.equal(withBudget.max_tokens, 16384);
  assert.equal(withBudget.reasoning_effort, "high");

  const offBody = buildChatRequest({
    protocol: "openai-completions",
    baseUrl: "http://127.0.0.1:8000/v1",
    modelId: "Muse-Glimmer-1.5-30B-INT4-Q4_K",
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 16384,
    stream: true,
    reasoningOff: true,
    thinkingBudget: 8192,
  }).body;
  assert.equal(Object.hasOwn(offBody, "thinking_budget"), false);

  assert.throws(() => buildChatRequest({
    protocol: "openai-completions",
    baseUrl: "http://127.0.0.1:8000/v1",
    modelId: "m",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    thinkingBudget: -1,
  }), /非负整数/);

  assert.throws(() => buildChatRequest({
    protocol: "openai-completions",
    baseUrl: "http://127.0.0.1:8000/v1",
    modelId: "m",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    thinkingBudget: 12.5,
  }), /非负整数/);
});

test("runChat sends top-level thinking_budget over HTTP and preserves it on retry", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    bodies.push(JSON.parse(raw));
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

  await runChat({
    model: {
      id: "local-omlx",
      name: "oMLX",
      preset: "custom",
      isLocal: true,
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      modelId: "Muse-Glimmer-1.5-30B-INT4-Q4_K",
      createdAt: new Date().toISOString(),
    },
    messages: [{ role: "user", content: "hi" }],
    maxTokens: 16384,
    thinkingBudget: 8192,
  });

  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal(body.thinking_budget, 8192);
    assert.equal(Object.hasOwn(body, "extra_body"), false);
  }
});

test("buildChatRequest preserves the editor message order across protocols", () => {
  const messages = [
    { role: "system" as const, content: "sys" },
    { role: "user" as const, content: "first" },
    { role: "assistant" as const, content: "reply" },
    { role: "user" as const, content: "second" },
  ];
  const base = {
    baseUrl: "http://127.0.0.1:8000/v1",
    apiKey: "test-key",
    modelId: "test-model",
    messages,
    stream: true,
  };

  const completions = buildChatRequest({ ...base, protocol: "openai-completions" }).body;
  assert.deepEqual(completions.messages, messages);

  const responses = buildChatRequest({ ...base, protocol: "openai-responses" }).body;
  assert.deepEqual(responses.input, messages.map((item) => ({ role: item.role, content: item.content })));

  const anthropic = buildChatRequest({ ...base, protocol: "anthropic-messages", maxTokens: 4096 }).body;
  assert.equal(anthropic.system, "sys");
  assert.deepEqual(anthropic.messages, [
    { role: "user", content: "first" },
    { role: "assistant", content: "reply" },
    { role: "user", content: "second" },
  ]);

  const gemini = buildChatRequest({ ...base, protocol: "gemini" }).body;
  assert.deepEqual(gemini.systemInstruction, { parts: [{ text: "sys" }] });
  assert.deepEqual(gemini.contents, [
    { role: "user", parts: [{ text: "first" }] },
    { role: "model", parts: [{ text: "reply" }] },
    { role: "user", parts: [{ text: "second" }] },
  ]);
});
