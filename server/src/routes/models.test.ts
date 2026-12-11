import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import type { ModelConfig } from "../../../shared/types";
import { HttpError } from "../services/storage";
import { createModelsRouter } from "./models";

test("catalog discovery and model updates only reuse a saved key at its original address", async (t) => {
  const savedKey = "fixture-original-secret";
  const freshKey = "fixture-replacement-secret";
  const original = "https://gateway.example.invalid/account-a/v1";
  const replacement = "https://gateway.example.invalid/account-b/v1";
  let providers: ModelConfig[] = [
    { id: "fixture", preset: "custom", name: "Fixture", baseUrl: original, apiKey: savedKey, isLocal: false, createdAt: "" },
    { id: "keyless", preset: "custom", name: "Keyless", baseUrl: original, isLocal: true, createdAt: "" },
  ];
  const discovered: Array<{ baseUrl: string; apiKey?: string }> = [];
  const app = express();
  app.use(express.json());
  app.use("/api/models", createModelsRouter({
    readModels: async () => structuredClone(providers),
    writeModels: async (models) => { providers = structuredClone(models); },
    discoverModels: async (baseUrl, apiKey) => {
      discovered.push({ baseUrl, apiKey });
      return [{ id: "fixture-model", name: "Fixture model" }];
    },
  }));
  app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error instanceof HttpError ? error.status : 500).json({ error: error.message });
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/models`;
  async function request(route: string, method: "POST" | "PUT", body: object) {
    const response = await fetch(url + route, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.ok(!text.includes(savedKey) && !text.includes(freshKey));
    return response.status;
  }

  const modelConfigId = "fixture";
  assert.equal(await request("/discover", "POST", { modelConfigId, baseUrl: ` ${original}/ ` }), 200);
  assert.deepEqual(discovered, [{ baseUrl: original, apiKey: savedKey }]);
  assert.equal(await request("/fixture", "PUT", { name: "Renamed fixture" }), 200);
  assert.equal(providers[0].apiKey, savedKey);
  for (const baseUrl of [replacement, "https://another.example.invalid/v1"]) {
    for (const apiKey of [undefined, "", "sk-****cret"]) {
      assert.equal(await request("/discover", "POST", { modelConfigId, baseUrl, apiKey }), 400);
      assert.equal(await request("/fixture", "PUT", { baseUrl, apiKey }), 400);
    }
  }
  assert.equal(discovered.length, 1);
  assert.equal(providers[0].baseUrl, original);
  assert.equal(providers[0].apiKey, savedKey);

  assert.equal(await request("/discover", "POST", { modelConfigId, baseUrl: replacement, apiKey: freshKey }), 200);
  assert.deepEqual(discovered[1], { baseUrl: replacement, apiKey: freshKey });
  assert.equal(await request("/fixture", "PUT", { baseUrl: replacement, apiKey: freshKey }), 200);
  assert.equal(providers[0].baseUrl, replacement);
  assert.equal(providers[0].apiKey, freshKey);
  assert.equal(await request("/keyless", "PUT", { baseUrl: replacement }), 200);
  assert.equal(providers[1].apiKey, undefined);
});
