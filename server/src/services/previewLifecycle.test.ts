import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { buildGpuLifecycleShim } from "../../../shared/previewLifecycle";

function lifecycleEnvironment(options: { worker?: boolean } = {}) {
  const listeners = new Map<string, Array<(event?: unknown) => void>>();
  const on = (target: string, type: string, callback: (event?: unknown) => void) => {
    const key = `${target}:${type}`;
    listeners.set(key, [...(listeners.get(key) ?? []), callback]);
  };
  const emit = (target: string, type: string, event?: unknown) => {
    for (const callback of listeners.get(`${target}:${type}`) ?? []) callback(event);
  };
  let now = 1000;
  let nativeSeq = 0;
  const nativeQueue = new Map<number, (timestamp?: number) => void>();
  let nativeCancelled = 0;
  const intervals = new Map<number, () => void>();
  let intervalSeq = 0;
  const timeouts = new Map<number, () => void>();
  let timeoutSeq = 0;
  const workers: Array<{ url: string; onmessage: (() => void) | null; terminated: boolean; terminate(): void }> = [];
  const createdUrls: string[] = [];
  const revoked: string[] = [];
  class FakeWorker {
    onmessage: (() => void) | null = null;
    terminated = false;
    constructor(readonly url: string) { workers.push(this); }
    terminate() { this.terminated = true; }
  }
  class FakeBlob { constructor(readonly parts: string[], readonly config?: unknown) {} }
  const FakeURL = {
    createObjectURL: () => { const url = `blob:null/${createdUrls.length}`; createdUrls.push(url); return url; },
    revokeObjectURL: (url: string) => { revoked.push(url); },
  };
  const document = {
    hidden: false,
    addEventListener: (type: string, callback: (event?: unknown) => void) => on("document", type, callback),
  };
  const parent = {};
  const window = {
    parent,
    performance: { now: () => now },
    requestAnimationFrame: (callback: (timestamp?: number) => void) => {
      const id = ++nativeSeq;
      nativeQueue.set(id, callback);
      return id;
    },
    cancelAnimationFrame: (id: number) => { if (nativeQueue.delete(id)) nativeCancelled += 1; },
    addEventListener: (type: string, callback: (event?: unknown) => void) => on("window", type, callback),
  };
  const sandbox: Record<string, unknown> = {
    window, document, Date: { now: () => now },
    setTimeout: (callback: () => void) => { const id = ++timeoutSeq; timeouts.set(id, callback); return id; },
    clearTimeout: (id: number) => { timeouts.delete(id); },
    setInterval: (callback: () => void) => { const id = ++intervalSeq; intervals.set(id, callback); return id; },
    clearInterval: (id: number) => { intervals.delete(id); },
  };
  if (options.worker) Object.assign(sandbox, { Worker: FakeWorker, Blob: FakeBlob, URL: FakeURL });
  vm.runInNewContext(buildGpuLifecycleShim("channel").slice(8, -9), sandbox);
  const runNative = (timestamp = now) => {
    const queued = [...nativeQueue.values()];
    nativeQueue.clear();
    for (const callback of queued) callback(timestamp);
  };
  return {
    window, document, intervals, nativeQueue, workers, createdUrls, revoked,
    now: () => now,
    advance: (milliseconds: number) => { now += milliseconds; },
    tick: () => { for (const callback of [...intervals.values()]) callback(); },
    runNative,
    nativeCancelled: () => nativeCancelled,
    setHidden: (hidden: boolean) => { document.hidden = hidden; emit("document", "visibilitychange"); },
    keepalive: (active: boolean) => emit("window", "mp-preview-keepalive", { detail: { active } }),
    pause: (paused: boolean) => emit("window", "message", { source: parent, data: { type: "mp-preview-pause", id: "channel", paused } }),
    dispose: () => emit("window", "message", { source: parent, data: { type: "mp-preview-dispose", id: "channel" } }),
  };
}

test("previews still pause requestAnimationFrame while hidden outside recording", () => {
  const env = lifecycleEnvironment();
  let calls = 0;
  env.window.requestAnimationFrame(() => { calls += 1; });
  assert.equal(env.nativeQueue.size, 1);
  env.runNative();
  assert.equal(calls, 1);
  env.setHidden(true);
  env.window.requestAnimationFrame(() => { calls += 1; });
  assert.equal(env.nativeQueue.size, 0);
  env.advance(100);
  env.tick();
  assert.equal(calls, 1);
  env.setHidden(false);
  assert.equal(env.nativeQueue.size, 1);
  env.runNative();
  assert.equal(calls, 2);
});

test("recording keepalive drives rAF with a fallback pump when the tab is hidden or occluded", () => {
  const env = lifecycleEnvironment();
  const frames: number[] = [];
  env.keepalive(true);
  assert.equal(env.intervals.size, 1);
  const loop = (timestamp?: number) => {
    frames.push(timestamp ?? -1);
    env.window.requestAnimationFrame(loop);
  };
  env.window.requestAnimationFrame(loop);
  assert.equal(env.nativeQueue.size, 1);
  env.setHidden(true);
  // 后台标签页不会触发原生 rAF，由补偿定时器接管并以 ~30fps（33ms）持续推帧。
  env.advance(25);
  env.tick();
  assert.deepEqual(frames, [1025]);
  assert.equal(env.nativeQueue.size, 1);
  assert.ok(env.nativeCancelled() >= 1);
  env.advance(33);
  env.tick();
  assert.deepEqual(frames, [1025, 1058]);
  env.keepalive(false);
  assert.equal(env.intervals.size, 0);
  env.advance(100);
  env.tick();
  assert.equal(frames.length, 2);
});

test("cancelled frames stay cancelled and keepalive does not bypass explicit pause or disposal", () => {
  const env = lifecycleEnvironment();
  env.keepalive(true);
  let cancelled = 0;
  const handle = env.window.requestAnimationFrame(() => { cancelled += 1; });
  env.window.cancelAnimationFrame(handle);
  env.setHidden(true);
  env.advance(100);
  env.tick();
  assert.equal(cancelled, 0);

  let paused = 0;
  env.setHidden(false);
  env.window.requestAnimationFrame(() => { paused += 1; });
  env.pause(true);
  env.advance(100);
  env.tick();
  assert.equal(paused, 0);
  env.pause(false);
  assert.equal(env.nativeQueue.size, 1);
  env.runNative();
  assert.equal(paused, 1);

  let disposed = 0;
  env.window.requestAnimationFrame(() => { disposed += 1; });
  env.dispose();
  env.advance(100);
  env.tick();
  env.runNative();
  assert.equal(disposed, 0);
  assert.equal(env.intervals.size, 0);
});

test("background keepalive prefers an unthrottled worker ticker and cleans it up", () => {
  const env = lifecycleEnvironment({ worker: true });
  env.keepalive(true);
  assert.equal(env.workers.length, 1);
  assert.equal(env.intervals.size, 0);
  assert.ok(env.createdUrls[0].startsWith("blob:null/"));
  let calls = 0;
  env.window.requestAnimationFrame(() => { calls += 1; });
  env.setHidden(true);
  env.advance(30);
  env.workers[0].onmessage?.();
  assert.equal(calls, 1);
  env.keepalive(false);
  assert.equal(env.workers[0].terminated, true);
  assert.deepEqual(env.revoked, env.createdUrls);
});

test("foreground keepalive does not preempt slow native frames, and takes over at 30fps once occluded", () => {
  const env = lifecycleEnvironment({ worker: true });
  env.keepalive(true);
  const frames: number[] = [];
  const loop = (timestamp?: number) => {
    frames.push(timestamp ?? -1);
    env.window.requestAnimationFrame(loop);
  };
  env.window.requestAnimationFrame(loop);
  // 前台原生 rAF 正常运行
  env.runNative(1000);
  assert.deepEqual(frames, [1000]);
  // 前台偶发慢帧（40ms < 80ms）时，Worker 不抢跑原生 rAF
  env.advance(40);
  env.workers[0].onmessage?.();
  assert.deepEqual(frames, [1000]);
  // 切到应用内其它页面（document.hidden 仍为 false，但原生 rAF 停摆超过 80ms）后，Worker 以 33ms 持续接管
  env.advance(50);
  env.workers[0].onmessage?.();
  assert.deepEqual(frames, [1000, 1090]);
  env.advance(33);
  env.workers[0].onmessage?.();
  assert.deepEqual(frames, [1000, 1090, 1123]);
  // 切回前台原生 rAF 恢复后，立刻交回原生调度
  env.advance(16);
  env.runNative(1139);
  assert.deepEqual(frames, [1000, 1090, 1123, 1139]);
  env.advance(40);
  env.workers[0].onmessage?.();
  assert.deepEqual(frames, [1000, 1090, 1123, 1139]);
  env.keepalive(false);
});
