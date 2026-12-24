import assert from "node:assert/strict";
import test from "node:test";
import type { CaseModelRunResult, RunRecord } from "../../../shared/types";
import { mergeRunRecord } from "./runMerge";

function makeResult(
  caseId: string,
  modelId: string,
  modelName: string,
  status: CaseModelRunResult["status"],
  answerText: string,
  contextLength?: number,
): CaseModelRunResult {
  return {
    caseId,
    contextLength,
    modelId,
    modelName,
    status,
    thinkingText: "",
    answerText,
    rawContent: answerText,
  };
}

test("mergeRunRecord updates a rerun model in place while keeping other models and order", () => {
  const existing: RunRecord = {
    id: "run-1",
    createdAt: "2026-12-08T07:50:00.000Z",
    status: "error",
    request: {
      caseIds: ["pelican"],
      modelIds: ["omlx::qwen-a::high", "omlx::qwen-b::high", "omlx::qwen-c::high"],
      targets: [
        { providerId: "omlx", modelId: "qwen-a", reasoningEffort: "high", label: "oMLX · qwen-a · high" },
        { providerId: "omlx", modelId: "qwen-b", reasoningEffort: "high", label: "oMLX · qwen-b · high" },
        { providerId: "omlx", modelId: "qwen-c", reasoningEffort: "high", label: "oMLX · qwen-c · high" },
      ],
      executionMode: "sequential",
      warmup: true,
      repeatCount: 1,
    },
    cases: [{ id: "pelican", title: "鹈鹕骑车", kind: "visual", renderMode: "svg" }],
    models: [
      { id: "omlx::qwen-a::high", name: "oMLX · qwen-a · high", isLocal: true, engine: "mlx" },
      { id: "omlx::qwen-b::high", name: "oMLX · qwen-b · high", isLocal: true, engine: "mlx" },
      { id: "omlx::qwen-c::high", name: "oMLX · qwen-c · high", isLocal: true, engine: "mlx" },
    ],
    results: [
      makeResult("pelican", "omlx::qwen-a::high", "oMLX · qwen-a · high", "completed", "svg-a"),
      makeResult("pelican", "omlx::qwen-b::high", "oMLX · qwen-b · high", "error", ""),
      makeResult("pelican", "omlx::qwen-c::high", "oMLX · qwen-c · high", "completed", "svg-c"),
    ],
  };

  const merged = mergeRunRecord(existing, {
    models: [{ id: "omlx::qwen-b::high", name: "oMLX · qwen-b · high", isLocal: true, engine: "mlx" }],
    targets: [{ providerId: "omlx", modelId: "qwen-b", reasoningEffort: "high", label: "oMLX · qwen-b · high" }],
    results: [makeResult("pelican", "omlx::qwen-b::high", "oMLX · qwen-b · high", "completed", "svg-b-v2")],
    replaceModelId: "omlx::qwen-b::high",
  });

  assert.equal(merged.id, "run-1");
  assert.equal(merged.status, "completed");
  assert.equal(merged.request.executionMode, "sequential");
  assert.deepEqual(
    merged.models.map((item) => item.id),
    ["omlx::qwen-a::high", "omlx::qwen-b::high", "omlx::qwen-c::high"],
  );
  assert.deepEqual(
    merged.results.map((item) => [item.modelId, item.status, item.answerText]),
    [
      ["omlx::qwen-a::high", "completed", "svg-a"],
      ["omlx::qwen-b::high", "completed", "svg-b-v2"],
      ["omlx::qwen-c::high", "completed", "svg-c"],
    ],
  );
});

test("mergeRunRecord replaces old modelId in place when rerun changes reasoning effort", () => {
  const existing: RunRecord = {
    id: "run-2",
    createdAt: "2026-12-08T07:50:00.000Z",
    status: "completed",
    request: {
      caseIds: ["pelican"],
      modelIds: ["omlx::qwen-a::medium", "omlx::qwen-b::medium"],
      targets: [
        { providerId: "omlx", modelId: "qwen-a", reasoningEffort: "medium", label: "oMLX · qwen-a · medium" },
        { providerId: "omlx", modelId: "qwen-b", reasoningEffort: "medium", label: "oMLX · qwen-b · medium" },
      ],
      executionMode: "parallel",
      warmup: true,
      repeatCount: 1,
    },
    cases: [{ id: "pelican", title: "鹈鹕骑车", kind: "visual", renderMode: "svg" }],
    models: [
      { id: "omlx::qwen-a::medium", name: "oMLX · qwen-a · medium", isLocal: true, engine: "mlx" },
      { id: "omlx::qwen-b::medium", name: "oMLX · qwen-b · medium", isLocal: true, engine: "mlx" },
    ],
    results: [
      makeResult("pelican", "omlx::qwen-a::medium", "oMLX · qwen-a · medium", "completed", "svg-a"),
      makeResult("pelican", "omlx::qwen-b::medium", "oMLX · qwen-b · medium", "completed", "svg-b-medium"),
    ],
  };

  const merged = mergeRunRecord(existing, {
    models: [{ id: "omlx::qwen-b::high", name: "oMLX · qwen-b · high", isLocal: true, engine: "mlx" }],
    targets: [{ providerId: "omlx", modelId: "qwen-b", reasoningEffort: "high", label: "oMLX · qwen-b · high" }],
    results: [makeResult("pelican", "omlx::qwen-b::high", "oMLX · qwen-b · high", "completed", "svg-b-high")],
    replaceModelId: "omlx::qwen-b::medium",
  });

  assert.deepEqual(
    merged.models.map((item) => item.id),
    ["omlx::qwen-a::medium", "omlx::qwen-b::high"],
  );
  assert.deepEqual(merged.request.modelIds, ["omlx::qwen-a::medium", "omlx::qwen-b::high"]);
  assert.deepEqual(
    merged.request.targets?.map((item) => item.reasoningEffort),
    ["medium", "high"],
  );
  assert.deepEqual(
    merged.results.map((item) => [item.modelId, item.answerText]),
    [
      ["omlx::qwen-a::medium", "svg-a"],
      ["omlx::qwen-b::high", "svg-b-high"],
    ],
  );
});

test("mergeRunRecord preserves, updates and clears run-level thinking budget overrides", () => {
  const existing: RunRecord = {
    id: "run-budget",
    createdAt: "2026-12-08T07:50:00.000Z",
    status: "completed",
    request: {
      caseIds: ["pelican"],
      modelIds: ["cloud::m"],
      executionMode: "manual",
      warmup: false,
      repeatCount: 1,
      overrideParams: { thinkingBudgetRatio: 0.5 },
    },
    cases: [{ id: "pelican", title: "鹈鹕骑车", kind: "visual", renderMode: "svg" }],
    models: [{ id: "cloud::m", name: "Cloud · m", isLocal: false }],
    results: [makeResult("pelican", "cloud::m", "Cloud · m", "completed", "svg")],
  };
  const patchBase = {
    models: [{ id: "omlx::m", name: "oMLX · m", isLocal: true }],
    targets: [{ providerId: "omlx", modelId: "m", label: "oMLX · m" }],
    results: [makeResult("pelican", "omlx::m", "oMLX · m", "completed", "svg-omlx")],
  };

  const preserved = mergeRunRecord(existing, patchBase);
  assert.equal(preserved.request.overrideParams?.thinkingBudgetRatio, 0.5);

  const updated = mergeRunRecord(existing, { ...patchBase, overrideParams: { thinkingBudgetRatio: 0.2 } });
  assert.equal(updated.request.overrideParams?.thinkingBudgetRatio, 0.2);

  const cleared = mergeRunRecord(existing, { ...patchBase, overrideParams: {} });
  assert.equal(cleared.request.overrideParams, undefined);
  assert.equal(Object.hasOwn(cleared.request, "overrideParams"), false);
});

test("mergeRunRecord merges overrideParams field-by-field without dropping temperature", () => {
  const existing: RunRecord = {
    id: "run-budget-temp",
    createdAt: "2026-12-08T07:50:00.000Z",
    status: "completed",
    request: {
      caseIds: ["pelican"],
      modelIds: ["omlx::m"],
      executionMode: "manual",
      warmup: false,
      repeatCount: 1,
      overrideParams: { temperature: 0.7, thinkingBudgetRatio: 0.5 },
    },
    cases: [{ id: "pelican", title: "鹈鹕骑车", kind: "visual", renderMode: "svg" }],
    models: [{ id: "omlx::m", name: "oMLX · m", isLocal: true }],
    results: [makeResult("pelican", "omlx::m", "oMLX · m", "completed", "svg")],
  };
  const patchBase = {
    models: [{ id: "omlx::m", name: "oMLX · m", isLocal: true }],
    targets: [{ providerId: "omlx", modelId: "m", label: "oMLX · m" }],
    results: [makeResult("pelican", "omlx::m", "oMLX · m", "completed", "svg-2")],
  };

  const omitted = mergeRunRecord(existing, patchBase);
  assert.deepEqual(omitted.request.overrideParams, { temperature: 0.7, thinkingBudgetRatio: 0.5 });

  const updated = mergeRunRecord(existing, { ...patchBase, overrideParams: { thinkingBudgetRatio: 0.2 } });
  assert.deepEqual(updated.request.overrideParams, { temperature: 0.7, thinkingBudgetRatio: 0.2 });

  const temperatureOnly = mergeRunRecord(existing, { ...patchBase, overrideParams: { temperature: 0.4 } });
  assert.deepEqual(temperatureOnly.request.overrideParams, { temperature: 0.4, thinkingBudgetRatio: 0.5 });

  const cleared = mergeRunRecord(existing, { ...patchBase, overrideParams: {} });
  assert.deepEqual(cleared.request.overrideParams, { temperature: 0.7 });
});

test("mergeRunRecord updates all context lengths for a single model without touching other models", () => {
  const existing: RunRecord = {
    id: "run-3",
    createdAt: "2026-12-08T07:50:00.000Z",
    status: "completed",
    request: {
      caseIds: ["ctx"],
      modelIds: ["omlx::m1", "omlx::m2"],
      targets: [
        { providerId: "omlx", modelId: "m1", label: "oMLX · m1" },
        { providerId: "omlx", modelId: "m2", label: "oMLX · m2" },
      ],
      contextLengths: [4096, 16384],
      executionMode: "manual",
      warmup: false,
      repeatCount: 1,
    },
    cases: [{ id: "ctx", title: "上下文测速", kind: "context-speed", contextLengths: [4096, 16384] }],
    models: [
      { id: "omlx::m1", name: "oMLX · m1", isLocal: true },
      { id: "omlx::m2", name: "oMLX · m2", isLocal: true },
    ],
    results: [
      makeResult("ctx", "omlx::m1", "oMLX · m1", "completed", "m1-4k", 4096),
      makeResult("ctx", "omlx::m2", "oMLX · m2", "pending", "", 4096),
      makeResult("ctx", "omlx::m1", "oMLX · m1", "completed", "m1-16k", 16384),
      makeResult("ctx", "omlx::m2", "oMLX · m2", "pending", "", 16384),
    ],
  };

  const merged = mergeRunRecord(existing, {
    models: [{ id: "omlx::m2", name: "oMLX · m2", isLocal: true }],
    targets: [{ providerId: "omlx", modelId: "m2", label: "oMLX · m2" }],
    results: [
      makeResult("ctx", "omlx::m2", "oMLX · m2", "completed", "m2-4k", 4096),
      makeResult("ctx", "omlx::m2", "oMLX · m2", "completed", "m2-16k", 16384),
    ],
    replaceModelId: "omlx::m2",
  });

  assert.equal(merged.status, "completed");
  assert.deepEqual(
    merged.results.map((item) => [item.contextLength, item.modelId, item.status, item.answerText]),
    [
      [4096, "omlx::m1", "completed", "m1-4k"],
      [4096, "omlx::m2", "completed", "m2-4k"],
      [16384, "omlx::m1", "completed", "m1-16k"],
      [16384, "omlx::m2", "completed", "m2-16k"],
    ],
  );
});
