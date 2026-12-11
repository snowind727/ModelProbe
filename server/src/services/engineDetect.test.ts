import assert from "node:assert/strict";
import test from "node:test";
import {
  detectEngineFromEndpoint,
  detectEngineFromHeaders,
  detectEngineFromModelItem,
  detectEngineFromProcessCommand,
} from "./engineDetect";
import { discoverModels, pingModel } from "./llmRunner";

test("model catalog and ping keep authenticated requests at the configured endpoint", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const redirectModes: Array<RequestInit["redirect"]> = [];
  globalThis.fetch = async (_url, options) => {
    redirectModes.push(options?.redirect);
    return new Response(null, { status: 302 });
  };
  const baseUrl = "https://gateway.example.invalid/v1";
  await assert.rejects(discoverModels(baseUrl, "fixture-key", "strata"), /HTTP 302/);
  const ping = await pingModel({
    id: "fixture", name: "Fixture", preset: "custom", isLocal: false, baseUrl,
    apiKey: "fixture-key", protocol: "gemini", createdAt: "",
  });
  assert.equal(ping.ok, false);
  await assert.rejects(discoverModels(baseUrl, undefined, "strata"), /HTTP 302/);
  assert.deepEqual(redirectModes, ["manual", "manual", "follow"]);
});

test("detectEngineFromModelItem prefers explicit engine fields and distinguishes Unsloth Studio backends", () => {
  assert.equal(detectEngineFromModelItem({ id: "m1", external_engine: "splash", owned_by: "omlx" }), "splash");
  assert.equal(detectEngineFromModelItem({ id: "m2", backend: "llama.cpp" }), "llama.cpp");
  assert.equal(detectEngineFromModelItem({ id: "m3", runtime: "Strata" }), "strata");
  assert.equal(detectEngineFromModelItem({ id: "m4", owned_by: "llamacpp" }), "llama.cpp");
  assert.equal(detectEngineFromModelItem({ id: "m5", owned_by: "omlx" }), "mlx");
  assert.equal(detectEngineFromModelItem({ id: "m6", model_format: "gguf", external_engine: null }, { isOmlx: true }), "splash");
  assert.equal(detectEngineFromModelItem({ id: "m7", source_path: "/u/.omlx/models/unsloth/foo.gguf" }, { isOmlx: true }), "splash");
  assert.equal(detectEngineFromModelItem({ id: "m8", model_format: "gguf", external_engine: "llama.cpp" }, { isOmlx: true }), "llama.cpp");
  assert.equal(detectEngineFromModelItem({ id: "deepseek-chat", owned_by: "deepseek" }), undefined);

  // Unsloth Studio serves both GGUF (quant present) and MLX models on the same port.
  assert.equal(
    detectEngineFromModelItem({ id: "unsloth/Qwen4-35B-A3B-UD-Q4_K_M", owned_by: "unsloth-studio", quant: "UD-Q4_K_M" }),
    "llama.cpp",
  );
  assert.equal(
    detectEngineFromModelItem({ id: "mlx-community/Qwen4-35B-A3B-4bit", owned_by: "unsloth-studio" }),
    "mlx",
  );
  assert.equal(
    detectEngineFromModelItem({ id: "custom/unknown-model", owned_by: "unsloth-studio" }),
    undefined,
  );
});

test("detectEngineFromHeaders checks engine headers before generic Server headers", () => {
  assert.equal(detectEngineFromHeaders(new Headers({ server: "llama.cpp" })), "llama.cpp");
  assert.equal(detectEngineFromHeaders(new Headers({ server: "uvicorn", "x-engine": "splash" })), "splash");
  assert.equal(detectEngineFromHeaders(new Headers({ server: "uvicorn" })), undefined);
  assert.equal(detectEngineFromHeaders(new Headers({ server: "unsloth-studio" })), undefined);
});

test("detectEngineFromProcessCommand identifies server binaries while ignoring model paths", () => {
  assert.equal(detectEngineFromProcessCommand("omlx-server"), "mlx");
  assert.equal(detectEngineFromProcessCommand("/opt/homebrew/bin/llama-server -m /Users/example/.omlx/models/foo.gguf"), "llama.cpp");
  assert.equal(detectEngineFromProcessCommand("python3 -m mlx_lm.server --model /tmp/strata-model"), "mlx");
  assert.equal(detectEngineFromProcessCommand("python3 -m splash_server --port 8001"), "splash");
  assert.equal(detectEngineFromProcessCommand("/Applications/Strata.app/Contents/MacOS/Strata --port 47831"), "strata");
  assert.equal(detectEngineFromProcessCommand("python3 custom_server.py --model /Users/example/.omlx/models/a"), undefined);
  assert.equal(
    detectEngineFromProcessCommand("/Users/example/.unsloth/studio/unsloth_studio/bin/python /Users/example/.unsloth/studio/unsloth_studio/bin/unsloth studio --api-only -H 127.0.0.1 -p 8888"),
    undefined,
  );
});

test("detectEngineFromEndpoint applies known default port and preset fallbacks only", () => {
  assert.equal(detectEngineFromEndpoint("http://127.0.0.1:47831/v1"), "strata");
  assert.equal(detectEngineFromEndpoint("http://127.0.0.1:9999/v1", "strata"), "strata");
  assert.equal(detectEngineFromEndpoint("http://127.0.0.1:8000/v1", "omlx"), "mlx");
  assert.equal(detectEngineFromEndpoint("http://127.0.0.1:8000/v1", "custom"), undefined);
  assert.equal(detectEngineFromEndpoint("https://api.deepseek.com/v1", "custom"), undefined);
});

test("discoverModels auto-detects engines across oMLX, Unsloth Studio, llama.cpp, Strata and leaves cloud empty", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  // 1. oMLX: /models detects owned_by=omlx -> fetches /models/status, respecting external_engine override.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "m1", owned_by: "omlx" }] }), {
        status: 200,
        headers: { server: "uvicorn", "content-type": "application/json" },
      });
    }
    if (url.endsWith("/models/status")) {
      return new Response(JSON.stringify({
        models: [
          { id: "qwen-mlx", model_path: "/u/.omlx/models/mlx-community/qwen-mlx", model_format: null, external_engine: null, is_helper: false },
          { id: "qwen-gguf", model_path: "/u/.omlx/gguf/qwen-gguf", source_path: "/u/.omlx/models/unsloth/qwen-gguf/qwen.gguf", model_format: "gguf", external_engine: null, is_helper: false },
          { id: "qwen-ext", model_path: "/u/.omlx/gguf/qwen-ext", model_format: "gguf", external_engine: "llama.cpp", is_helper: false },
        ],
      }), { status: 200, headers: { server: "uvicorn", "content-type": "application/json" } });
    }
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;

  const omlxModels = await discoverModels("http://example-omlx.local/v1", undefined, "custom");
  assert.deepEqual(
    omlxModels.map((m) => [m.id, m.engine]),
    [["qwen-ext", "llama.cpp"], ["qwen-mlx", "mlx"], ["qwen-gguf", "splash"]],
  );

  // 2. Unsloth Studio: mixed GGUF and MLX models.
  globalThis.fetch = (async () => new Response(JSON.stringify({
    data: [
      { id: "unsloth/Qwen4-35B-A3B-UD-Q4_K_M", owned_by: "unsloth-studio", quant: "UD-Q4_K_M" },
      { id: "mlx-community/Qwen4-35B-A3B-4bit", owned_by: "unsloth-studio" },
    ],
  }), { status: 200, headers: { server: "unsloth-studio", "content-type": "application/json" } })) as typeof fetch;

  const unslothModels = await discoverModels("http://example-unsloth.local/v1", undefined, "custom");
  assert.deepEqual(
    unslothModels.map((m) => [m.id, m.engine]),
    [["unsloth/Qwen4-35B-A3B-UD-Q4_K_M", "llama.cpp"], ["mlx-community/Qwen4-35B-A3B-4bit", "mlx"]],
  );

  // 3. llama-server via HTTP Server header.
  globalThis.fetch = (async () => new Response(JSON.stringify({
    data: [{ id: "qwen.gguf" }],
  }), { status: 200, headers: { server: "llama.cpp", "content-type": "application/json" } })) as typeof fetch;

  const llamaModels = await discoverModels("http://example-llama.local/v1", undefined, "custom");
  assert.deepEqual(llamaModels.map((m) => [m.id, m.engine]), [["qwen.gguf", "llama.cpp"]]);

  // 4. Strata via default port :47831 fallback.
  globalThis.fetch = (async () => new Response(JSON.stringify({
    data: [{ id: "iq3_s" }],
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;

  const strataModels = await discoverModels("http://strata.local:47831/v1", undefined, "custom");
  assert.deepEqual(strataModels.map((m) => [m.id, m.engine]), [["iq3_s", "strata"]]);

  // 5. Cloud API stays undefined.
  globalThis.fetch = (async () => new Response(JSON.stringify({
    data: [{ id: "deepseek-chat", owned_by: "deepseek" }],
  }), { status: 200, headers: { server: "cloudflare", "content-type": "application/json" } })) as typeof fetch;

  const cloudModels = await discoverModels("https://api.deepseek.com/v1", undefined, "custom");
  assert.deepEqual(cloudModels.map((m) => [m.id, m.engine]), [["deepseek-chat", undefined]]);
});
