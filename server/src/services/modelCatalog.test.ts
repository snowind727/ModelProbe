import assert from "node:assert/strict";
import test from "node:test";
import { detectLocalBaseUrl, mergeCatalogModels } from "../../../shared/modelCatalog";
import type { DiscoveredModel } from "../../../shared/types";

test("updating catalog preserves custom names, settings and order of existing models when adding a new model", () => {
  const current: DiscoveredModel[] = [
    {
      id: "unloaded-model",
      name: "本地暂未加载模型",
      engine: "llama.cpp",
      input: ["text"],
    },
    {
      id: "qwen4-ram",
      name: "Qwen4-35B-A3B-4bit-RAM",
      engine: "mlx",
      contextWindow: 65536,
      maxTokens: 4096,
      input: ["text", "image"],
      reasoningEnabled: true,
      reasoningEfforts: [{ level: "high", apiValue: "high" }],
    },
    {
      id: "qwen4-ssd",
      name: "Qwen4-35B-A3B-4bit-SSD",
      engine: "mlx",
      input: ["text"],
      reasoningEnabled: false,
      reasoningEfforts: [],
    },
  ];

  const catalog: DiscoveredModel[] = [
    {
      id: "qwen4-ssd",
      name: "Qwen/qwen4-ssd",
      input: ["text"],
      reasoningEnabled: true,
      reasoningEfforts: [{ level: "medium", apiValue: "medium" }],
    },
    {
      id: "qwen4-ram",
      name: "Qwen/qwen4-ram",
      input: ["text"],
      reasoningEnabled: false,
      reasoningEfforts: [],
    },
    {
      id: "gemma-new",
      name: "Google/gemma-new",
      input: ["text"],
      reasoningEnabled: true,
      reasoningEfforts: [{ level: "low", apiValue: "low" }],
    },
  ];

  const merged = mergeCatalogModels(current, catalog, ["qwen4-ram", "qwen4-ssd", "gemma-new"]);

  assert.deepEqual(merged.map((m) => m.id), ["gemma-new", "unloaded-model", "qwen4-ram", "qwen4-ssd"]);
  assert.deepEqual(merged[0], catalog[2]);
  assert.deepEqual(merged[1], current[0]);
  assert.deepEqual(merged[2], current[1]);
  assert.deepEqual(merged[3], current[2]);
});

test("updating catalog removes unchecked models and fills blank names or missing defaults", () => {
  const current: DiscoveredModel[] = [
    { id: "model-a", name: "   " },
    { id: "model-b", name: "自定义 B", engine: "strata" },
  ];

  const catalog: DiscoveredModel[] = [
    { id: "model-a", name: "Org/model-a", engine: "mlx", input: ["text", "image"] },
    { id: "model-b", name: "Org/model-b" },
    { id: "model-c", name: "Org/model-c" },
  ];

  const merged = mergeCatalogModels(current, catalog, ["model-a", "model-c"]);

  assert.deepEqual(merged, [
    { id: "model-c", name: "Org/model-c" },
    {
      id: "model-a",
      name: "Org/model-a",
      engine: "mlx",
      input: ["text", "image"],
    },
  ]);
});

test("detectLocalBaseUrl recognizes the full 127.0.0.0/8 loopback range and keeps other local hosts", () => {
  for (const url of [
    "http://127.0.0.1:8000/v1",
    "http://127.0.0.2:8000/v1",
    "127.0.0.254",
    "http://127.12.34.56",
    "http://localhost:11434",
    "http://my-mac.local:8000/v1",
    "http://[::1]:8000/v1",
    "http://0.0.0.0:8000",
    "http://10.0.0.8:8000",
    "http://192.168.1.20:8000",
    "http://172.16.0.1:8000",
    "http://172.31.255.255:8000",
  ]) {
    assert.equal(detectLocalBaseUrl(url), true, url);
  }
});

test("detectLocalBaseUrl does not treat numeric-prefixed domains or invalid addresses as local", () => {
  for (const url of [
    "https://10.example.com/v1",
    "https://192.168.example.com/v1",
    "https://172.16.example.com/v1",
    "https://127.0.0.1.example.com/v1",
    "https://example.com/v1",
    "https://11.0.0.1/v1",
    "https://192.169.1.1/v1",
    "https://172.32.0.1/v1",
    "https://10.0.0.256/v1",
    "https://127.0.0.1.5/v1",
    "http://[::2]:8000",
    "10.example.com:bad-port",
  ]) {
    assert.equal(detectLocalBaseUrl(url), false, url);
  }
});
