import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { REPO_ROOT } from "./storage";

function environment(width = 2636, height = 1690, pending = false) {
  type Track = { readyState: string; stops: number; stop(): void };
  const track = (): Track => ({ readyState: "live", stops: 0, stop() { this.readyState = "ended"; this.stops++; } });
  const screen = track(), audio = track(), canvasTrack = track();
  class Stream {
    constructor(readonly tracks: Track[]) {}
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter((item) => item !== audio); }
    getAudioTracks() { return this.tracks.filter((item) => item === audio); }
  }
  const source = new Stream([screen, audio]);
  let removed = 0, paused = 0, cancelled = 0;
  const video = {
    muted: false, playsInline: false, autoplay: false, style: { cssText: "" }, tabIndex: 0, srcObject: null as unknown,
    videoWidth: width, videoHeight: height, readyState: 4,
    setAttribute() {}, play: () => pending ? new Promise<void>(() => {}) : Promise.resolve(),
    pause: () => { paused++; }, remove: () => { removed++; },
  };
  const draws: Array<{ width: number; height: number; args: number[] }> = [];
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ fillStyle: "", fillRect() {}, drawImage: (_video: unknown, ...args: number[]) => { draws.push({ width: canvas.width, height: canvas.height, args }); } }),
    captureStream: (fps: number) => { assert.equal(fps, 30); return new Stream([canvasTrack]); },
  };
  const frames: Array<() => void> = [];
  const controller = new AbortController();
  const sourceCode = fs.readFileSync(path.join(REPO_ROOT, "client/src/lib/htmlRecordingStream.ts"), "utf8");
  const exports: { createHtmlRecordingStream?: (source: unknown, signal: AbortSignal, quality?: "2k" | "4k") => Promise<{ stream: Stream; release(): void }> } = {};
  vm.runInNewContext(ts.transpileModule(sourceCode, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
    exports, document: { createElement: (tag: string) => tag === "video" ? video : canvas, body: { appendChild() {} } },
    MediaStream: Stream, requestAnimationFrame: (callback: () => void) => { frames.push(callback); return frames.length; },
    cancelAnimationFrame: () => { cancelled++; }, setTimeout, clearTimeout, DOMException, Error,
  });
  return {
    source, screen, audio, canvasTrack, canvas, video, frames, draws, controller,
    counts: () => ({ removed, paused, cancelled }),
    start: (quality?: "2k" | "4k") => exports.createHtmlRecordingStream!(source, controller.signal, quality),
  };
}

test("high-DPI cropped frames are composited at bounded even dimensions and preserve audio", async () => {
  const env = environment(); const recording = await env.start();
  assert.equal(env.canvas.height, 1440);
  assert.equal(env.canvas.width % 2, 0);
  assert.ok(env.canvas.width <= 2560);
  assert.equal(env.draws.length, 1, "draw a valid frame before capture starts");
  assert.equal(recording.stream.getVideoTracks()[0], env.canvasTrack);
  assert.equal(recording.stream.getAudioTracks()[0], env.audio);
  assert.equal(env.video.muted, true, "the capture playback must not feed audio back into the tab");
  recording.release();
  assert.equal(env.canvasTrack.stops, 1);
  assert.equal(env.audio.stops, 1);
  assert.equal(env.screen.stops, 0, "source stream cleanup remains with the capture owner");
});

test("crop changes keep encoder dimensions fixed and letterbox without stretching", async () => {
  const env = environment(); const recording = await env.start();
  const width = env.canvas.width, height = env.canvas.height;
  env.video.videoWidth = 1400; env.video.videoHeight = 1400;
  env.frames[0]();
  assert.equal(env.canvas.width, width); assert.equal(env.canvas.height, height);
  const [x, y, drawWidth, drawHeight] = env.draws.at(-1)!.args;
  assert.equal(drawWidth, drawHeight, "square content remains square after resizing");
  assert.ok(x > 0); assert.equal(y, 0);
  assert.ok(drawWidth <= width && drawHeight <= height);
  recording.release();
});

test("small source frames are not unnecessarily upscaled", async () => {
  const env = environment(640, 480); const recording = await env.start();
  assert.equal(env.canvas.width, 640); assert.equal(env.canvas.height, 480);
  recording.release();
});

test("4k quality targets 3840x2160 bounded even dimensions", async () => {
  const env = environment(2344, 1318); const recording = await env.start("4k");
  assert.equal(env.canvas.width, 3840);
  assert.equal(env.canvas.height, 2160);
  recording.release();
});

test("abort releases the hidden playback and composite tracks and later frames stop drawing", async () => {
  const env = environment(); const recording = await env.start();
  env.controller.abort(); recording.release();
  const before = env.draws.length; env.frames[0]();
  assert.equal(env.draws.length, before);
  assert.deepEqual(env.counts(), { removed: 1, paused: 1, cancelled: 1 });
  assert.equal(env.canvasTrack.stops, 1); assert.equal(env.audio.stops, 1);
  assert.equal(env.video.srcObject, null);
});

test("abort during playback startup rejects promptly and removes the hidden video", async () => {
  const env = environment(2636, 1690, true);
  const promise = env.start(); env.controller.abort();
  await assert.rejects(promise, { name: "AbortError" });
  assert.equal(env.counts().removed, 1);
  assert.equal(env.video.srcObject, null);
  assert.equal(env.frames.length, 0);
});
