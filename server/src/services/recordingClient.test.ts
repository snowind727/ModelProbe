import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { REPO_ROOT } from "./storage";

// 使用轻量 hook 宿主验证消息和保存生命周期，无需真实文件对话框或摄像头权限。
function clientRecording(
  pickerResults: Array<"save" | "cancel" | "pending">,
  webm = false,
  convertResults: Array<"ok" | "fail" | "pending"> = [],
) {
  const state: unknown[] = [];
  const effects: Array<() => (() => void) | void> = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const commands: Array<{ command: string; session: string }> = [];
  const written: Blob[] = [];
  const actions: string[] = [];
  let converted = 0;
  let htmlCallbacks: {
    onStarted(): void; onStopping(): void; onNotice(message: string): void;
    onComplete(buffer: ArrayBuffer, mimeType: string): void; onError(error: Error): void;
  } | undefined;
  let resolvePicker: (() => void) | undefined;
  let rejectConvert: ((err: Error) => void) | undefined;
  type Timer = { callback: () => void; milliseconds: number; cancelled: boolean };
  const timers: Timer[] = [];
  const intervals: Timer[] = [];
  const react = {
    useState: (initial: unknown) => {
      const index = state.push(initial) - 1;
      return [initial, (value: unknown) => { state[index] = value; }];
    },
    useRef: (value: unknown) => ({ current: value }),
    useCallback: (callback: unknown) => callback,
    useEffect: (effect: typeof effects[number]) => { effects.push(effect); },
  };
  const child = { postMessage: (message: typeof commands[number]) => { commands.push(message); actions.push(message.command); } };
  const frame = { contentWindow: child, isConnected: true, srcdoc: "<html></html>" };
  const window = {
    addEventListener: (type: string, callback: (event: unknown) => void) => listeners.set(type, callback),
    removeEventListener: (type: string) => listeners.delete(type),
    showSaveFilePicker: async (options: { suggestedName: string }) => {
      actions.push("picker"); assert.ok(options.suggestedName.endsWith(".mp4"));
      const choice = pickerResults.shift();
      if (choice === "cancel") throw Object.assign(new Error("cancel"), { name: "AbortError" });
      if (choice === "pending") await new Promise<void>((resolve) => { resolvePicker = resolve; });
      return { createWritable: async () => ({ write: async (blob: Blob) => { written.push(blob); }, close: async () => {}, abort: async () => {} }) };
    },
  };
  const source = fs.readFileSync(path.join(REPO_ROOT, "client/src/lib/useCanvasRecording.ts"), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports: {
    useCanvasRecording?: (label: string) => {
      start: (target: unknown) => void;
      stop: () => void;
      save: () => Promise<void>;
      cancelStart: () => void;
      reset: () => void;
    };
  } = {};
  vm.runInNewContext(compiled, {
    exports, require: (id: string) => id === "react" ? react : id.includes("htmlRecording") ? {
      startHtmlRecording: async (_frame: unknown, callbacks: NonNullable<typeof htmlCallbacks>, signal: AbortSignal) => {
        actions.push("html-start"); htmlCallbacks = callbacks;
        signal.addEventListener("abort", () => actions.push("html-cancel"));
        callbacks.onStarted();
        return { stop: () => { actions.push("html-stop"); callbacks.onStopping(); } };
      },
    } : {
      convertRecordingToMp4: async () => {
        converted += 1;
        const mode = convertResults.shift() ?? "ok";
        if (mode === "fail") throw new Error("转换失败");
        if (mode === "pending") {
          await new Promise<void>((_, reject) => { rejectConvert = reject; });
        }
        return new Blob(["mp4"], { type: "video/mp4" });
      },
    },
    window, Blob, ArrayBuffer, AbortController, crypto: { randomUUID: () => "session" },
    setTimeout: (callback: () => void, milliseconds: number) => { const timer = { callback, milliseconds, cancelled: false }; timers.push(timer); return timer; },
    clearTimeout: (timer?: Timer) => { if (timer) timer.cancelled = true; },
    setInterval: (callback: () => void, milliseconds: number) => { const timer = { callback, milliseconds, cancelled: false }; intervals.push(timer); return timer; },
    clearInterval: (timer?: Timer) => { if (timer) timer.cancelled = true; },
    URL: { revokeObjectURL() {} },
  });
  const recording = exports.useCanvasRecording!("3D test");
  const cleanups = effects.map((effect) => effect());
  const send = (type: string) => listeners.get("message")?.({ source: child, data: {
    type, id: "preview", session: "session", buffer: new ArrayBuffer(8), mimeType: webm ? "video/webm" : "video/mp4",
  } });
  return {
    recording, state, actions, commands, written, converted: () => converted,
    send, timers, intervals, resolvePicker: () => resolvePicker?.(),
    rejectConvert: (err: Error) => rejectConvert?.(err),
    beginHtml: async () => { recording.start({ iframe: frame, channelId: "preview", kind: "html" }); await new Promise(setImmediate); },
    completeHtml: async () => { htmlCallbacks?.onComplete(new ArrayBuffer(8), "video/webm"); for (let i = 0; i < 5; i++) await new Promise(setImmediate); },
    begin: () => recording.start({ iframe: frame, channelId: "preview" }),
    start: () => { recording.start({ iframe: frame, channelId: "preview" }); send("mp-recording-started"); },
    complete: async () => { send("mp-recording-complete"); for (let i = 0; i < 5; i += 1) await new Promise(setImmediate); },
    cleanup: () => cleanups.forEach((cleanup) => cleanup?.()),
  };
}

test("native MP4 is normalized before saving because its container may contain VP9 and Opus", async () => {
  const client = clientRecording(["save"]);
  try {
    client.start(); client.recording.stop();
    assert.deepEqual(client.actions, ["start", "stop", "picker"]);
    assert.equal(client.written.length, 0);
    await client.complete();
    assert.equal(client.written.length, 1);
    assert.equal(client.written[0].type, "video/mp4");
    assert.equal(client.converted(), 1);
    assert.equal(client.state[0], "ready");
  } finally { client.cleanup(); }
});

test("cancelling save retains converted video for a second save without reconversion", async () => {
  const client = clientRecording(["cancel", "save"], true);
  try {
    client.start(); client.recording.stop(); await client.complete();
    assert.equal(client.written.length, 0);
    assert.equal(client.converted(), 1);
    assert.equal(client.state[2], true);
    assert.equal(client.state[0], "ready");
    await client.recording.save();
    assert.equal(client.written.length, 1);
    assert.equal(client.converted(), 1);
  } finally { client.cleanup(); }
});

test("unmounting the preview cancels its active recording", () => {
  const client = clientRecording([]);
  client.start(); client.cleanup();
  assert.equal(client.commands.at(-1)?.command, "cancel");
});

test("a lost first start message is retried until the iframe acknowledges readiness", () => {
  const client = clientRecording([]);
  try {
    client.begin();
    const retry = client.intervals.find((timer) => !timer.cancelled)!;
    retry.callback();
    assert.equal(client.commands.filter((command) => command.command === "start").length, 2);
    client.send("mp-recording-preparing");
    assert.equal(retry.cancelled, true);
    assert.equal(client.state[0], "starting");
    client.send("mp-recording-awaiting-gesture");
    assert.equal(client.state[0], "awaiting");
    assert.ok(client.timers.every((timer) => timer.cancelled));
    client.recording.cancelStart();
    assert.equal(client.state[0], "idle");
    assert.equal(client.commands.at(-1)?.command, "cancel");
    client.send("mp-recording-started");
    assert.equal(client.state[0], "idle");
  } finally { client.cleanup(); }
});

test("taking time in the save dialog does not cancel the first recording", async () => {
  const client = clientRecording(["pending"]);
  try {
    client.start(); client.recording.stop();
    const timeout = client.timers.find((timer) => timer.milliseconds === 20000 && !timer.cancelled)!;
    timeout.cancelled = true; timeout.callback();
    assert.equal(client.state[0], "stopping");
    assert.ok(!client.commands.some((command) => command.command === "cancel"));
    client.resolvePicker();
    await client.complete();
    assert.equal(client.written.length, 1);
    assert.equal(client.state[0], "ready");
  } finally { client.cleanup(); }
});

test("cancelling save dialog in save() skips conversion when not yet converted", async () => {
  const client = clientRecording(["save", "cancel"], true, ["fail", "ok"]);
  try {
    client.start(); client.recording.stop(); await client.complete();
    assert.equal(client.converted(), 1);
    assert.equal(client.state[0], "ready");
    assert.ok(String(client.state[3]).length > 0);
    await client.recording.save();
    assert.equal(client.converted(), 1);
    assert.equal(client.written.length, 0);
    assert.equal(client.state[0], "ready");
  } finally { client.cleanup(); }
});

test("reset clears cached video and ignores in-flight conversion errors", async () => {
  const client = clientRecording([], true, ["pending"]);
  try {
    client.start(); client.recording.stop();
    client.send("mp-recording-complete");
    await new Promise(setImmediate);
    assert.equal(client.state[0], "processing");
    assert.equal(client.state[2], true);
    client.recording.reset();
    assert.equal(client.state[0], "idle");
    assert.equal(client.state[2], false);
    client.rejectConvert(Object.assign(new Error("aborted"), { name: "AbortError" }));
    for (let i = 0; i < 5; i += 1) await new Promise(setImmediate);
    assert.equal(client.state[0], "idle");
    assert.equal(client.state[2], false);
    assert.equal(client.state[3], "");
  } finally { client.cleanup(); }
});


test("HTML recording shares MP4 conversion and saving without sending Canvas commands", async () => {
  const client = clientRecording(["save"]);
  try {
    await client.beginHtml();
    assert.equal(client.state[0], "recording");
    client.recording.stop();
    assert.deepEqual(client.actions, ["html-start", "html-stop", "picker"]);
    assert.equal(client.commands.length, 0);
    await client.completeHtml();
    assert.equal(client.converted(), 1);
    assert.equal(client.written.length, 1);
    assert.equal(client.state[0], "ready");
  } finally { client.cleanup(); }
});

test("reset aborts HTML capture and ignores any late completion from the previous recording", async () => {
  const client = clientRecording([]);
  try {
    await client.beginHtml();
    client.recording.reset();
    assert.ok(client.actions.includes("html-cancel"));
    await client.completeHtml();
    assert.equal(client.converted(), 0);
    assert.equal(client.state[0], "idle");
    assert.equal(client.state[2], false);
  } finally { client.cleanup(); }
});
