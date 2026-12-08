import assert from "node:assert/strict";
import test from "node:test";
import { mergeCatalogModels } from "../../../shared/modelCatalog";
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

  assert.deepEqual(merged.map((m) => m.id), ["unloaded-model", "qwen4-ram", "qwen4-ssd", "gemma-new"]);
  assert.deepEqual(merged[0], current[0]);
  assert.deepEqual(merged[1], current[1]);
  assert.deepEqual(merged[2], current[2]);
  assert.deepEqual(merged[3], catalog[2]);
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
    {
      id: "model-a",
      name: "Org/model-a",
      engine: "mlx",
      input: ["text", "image"],
    },
    { id: "model-c", name: "Org/model-c" },
  ]);
});
