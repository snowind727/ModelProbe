import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createProbeApp } from "../app";
import { CUSTOM_DIR } from "../services/storage";

async function readObject(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  assert.ok(value != null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

test("case API saves token overrides for visual/text cases and excludes speed cases", async (t) => {
  const server = createProbeApp({ staticDir: false }).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((err) => err ? reject(err) : resolve());
    server.closeAllConnections();
  }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/cases`;

  for (const kind of ["visual", "text", "context-speed"] as const) {
    const id = `test-token-limits-${randomUUID()}`;
    t.after(() => fs.rm(path.join(CUSTOM_DIR, `${id}.json`), { force: true }));
    const input = { id, title: "Token limit test", kind, description: "", messages: [{ role: "user", content: "hello" }] };
    const post = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, contextWindow: 262144, maxTokens: 131072, autoSplit: true }),
    });
    assert.equal(post.status, 201);
    const created = await readObject(post);
    const stored = await readObject(await fetch(`${url}/${id}`));
    for (const result of [created, stored]) {
      assert.equal(result.autoSplit, kind === "visual" ? true : undefined);
    }
    if (kind === "context-speed") {
      for (const result of [created, stored]) {
        assert.equal(Object.hasOwn(result, "contextWindow"), false);
        assert.equal(Object.hasOwn(result, "maxTokens"), false);
      }
      continue;
    }
    for (const result of [created, stored]) {
      assert.equal(result.contextWindow, 262144);
      assert.equal(result.maxTokens, 131072);
    }

    for (const field of ["contextWindow", "maxTokens"]) {
      for (const invalid of [0, -1, 1.5, "131072"]) {
        const response = await fetch(`${url}/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...input, [field]: invalid }),
        });
        assert.equal(response.status, 400);
        await response.json();
      }
    }
    const overflow = await fetch(`${url}/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, contextWindow: 1024, maxTokens: 1024 }),
    });
    assert.equal(overflow.status, 400);
    await overflow.json();
    // Omitting the field on save restores inheritance instead of retaining the old override.
    const cleared = await fetch(`${url}/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    assert.equal(cleared.status, 200);
    for (const result of [await readObject(cleared), await readObject(await fetch(`${url}/${id}`))]) {
      assert.equal(Object.hasOwn(result, "contextWindow"), false);
      assert.equal(Object.hasOwn(result, "maxTokens"), false);
      assert.equal(Object.hasOwn(result, "autoSplit"), false);
    }
  }
});

test("shipped cases are builtin and custom cases cannot be overwritten or shadowed", async (t) => {
  const server = createProbeApp({ staticDir: false }).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((err) => err ? reject(err) : resolve());
    server.closeAllConnections();
  }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/cases`;

  const list = await (await fetch(url)).json() as Array<{ id: string; builtin?: boolean; title: string }>;
  const expectedBuiltins = [
    "speed-context-ladder",
    "text-chat",
    "visual-pelican-svg",
    "visual-pomodoro-html",
    "visual-coder-study-3d",
  ];
  for (const id of expectedBuiltins) {
    const found = list.find((item) => item.id === id);
    assert.ok(found, `expected builtin case ${id}`);
    assert.equal(found.builtin, true);
  }

  // Creating a custom case must not overwrite an existing custom case
  const customId = `test-no-overwrite-${randomUUID()}`;
  t.after(() => fs.rm(path.join(CUSTOM_DIR, `${customId}.json`), { force: true }));
  const first = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: customId, title: "原始自建", kind: "text", description: "", messages: [{ role: "user", content: "v1" }] }),
  });
  assert.equal(first.status, 201);
  const dup = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: customId, title: "尝试覆盖", kind: "text", description: "", messages: [{ role: "user", content: "v2" }] }),
  });
  assert.equal(dup.status, 409);
  const stored = await readObject(await fetch(`${url}/${customId}`));
  assert.equal(stored.title, "原始自建");
  assert.equal(stored.builtin, false);

  // Even if a custom case file shares an ID with a builtin case, the custom case takes precedence
  const shadowId = "visual-pelican-svg";
  const shadowPath = path.join(CUSTOM_DIR, `test-shadow-${randomUUID()}.json`);
  t.after(() => fs.rm(shadowPath, { force: true }));
  await fs.writeFile(shadowPath, JSON.stringify({
    id: shadowId,
    title: "用户自定义同名用例",
    kind: "text",
    description: "",
    messages: [{ role: "user", content: "custom" }],
  }));
  const afterShadow = await (await fetch(url)).json() as Array<{ id: string; builtin?: boolean; title: string }>;
  const matches = afterShadow.filter((item) => item.id === shadowId);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].builtin, false);
  assert.equal(matches[0].title, "用户自定义同名用例");
});

test("case API persists the edited message order without reordering", async (t) => {
  const server = createProbeApp({ staticDir: false }).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((err) => err ? reject(err) : resolve());
    server.closeAllConnections();
  }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/cases`;
  const id = `test-message-order-${randomUUID()}`;
  t.after(() => fs.rm(path.join(CUSTOM_DIR, `${id}.json`), { force: true }));
  const messages = [
    { role: "user", content: "second" },
    { role: "system", content: "middle-system" },
    { role: "assistant", content: "first-reply" },
    { role: "user", content: "final" },
  ];
  const create = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, title: "Order test", kind: "text", description: "", messages }),
  });
  assert.equal(create.status, 201);
  assert.deepEqual((await readObject(create)).messages, messages);

  const reordered = [messages[3], messages[0], messages[2], messages[1]];
  const update = await fetch(`${url}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, title: "Order test", kind: "text", description: "", messages: reordered }),
  });
  assert.equal(update.status, 200);
  assert.deepEqual((await readObject(update)).messages, reordered);
  assert.deepEqual((await readObject(await fetch(`${url}/${id}`))).messages, reordered);
});
