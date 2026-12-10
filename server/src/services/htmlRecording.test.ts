import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { REPO_ROOT } from "./storage";

function environment(options: { audio?: boolean; pending?: boolean; wrongSurface?: boolean; cropFails?: boolean; failVp8?: boolean; unsupported?: boolean } = {}) {
  const actions: string[] = [];
  const notices: string[] = [];
  const completed: Array<{ buffer: ArrayBuffer; type: string }> = [];
  const errors: Error[] = [];
  const track = (kind: string) => {
    const handlers = new Map<string, () => void>();
    return {
      kind, readyState: "live", stops: 0,
      getSettings: () => ({ displaySurface: options.wrongSurface ? "monitor" : "browser" }),
      cropTo: async (_target: unknown) => { actions.push("crop"); if (options.cropFails) throw new Error("wrong tab"); },
      stop() { this.readyState = "ended"; this.stops++; },
      addEventListener: (event: string, callback: () => void) => handlers.set(event, callback),
      removeEventListener: (event: string) => handlers.delete(event),
      end() { this.readyState = "ended"; handlers.get("ended")?.(); },
    };
  };
  const video = track("video"), audio = track("audio");
  const tracks = [video, ...(options.audio === false ? [] : [audio])];
  const stream = { getTracks: () => tracks, getVideoTracks: () => [video], getAudioTracks: () => tracks.filter((item) => item.kind === "audio") };
  const canvasVideo = track("video");
  const encodedStream = { getTracks: () => [canvasVideo, ...stream.getAudioTracks()], getVideoTracks: () => [canvasVideo], getAudioTracks: () => stream.getAudioTracks() };
  const encoders: Encoder[] = [];
  class Encoder {
    static isTypeSupported = () => true;
    state = "inactive";
    mimeType: string;
    onstart?: () => void;
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => void;
    onerror?: () => void;
    constructor(readonly input: typeof encodedStream, config: { mimeType: string }) { assert.equal(input, encodedStream); this.mimeType = config.mimeType; encoders.push(this); }
    start() {
      actions.push("encode:" + this.mimeType);
      if (options.failVp8 && this.mimeType.includes("vp8")) throw new Error("unsupported encoder");
      this.state = "recording"; queueMicrotask(() => this.onstart?.());
    }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => { this.ondataavailable?.({ data: new Blob(["encoded video"], { type: this.mimeType }) }); this.onstop?.(); });
    }
  }
  let resolveCapture: ((captured: typeof stream) => void) | undefined;
  const controller = new AbortController();
  const iframe = {};
  const callbacks = {
    onStarted: () => actions.push("started"), onStopping: () => actions.push("stopping"), onLimit: () => actions.push("limit"),
    onNotice: (message: string) => notices.push(message), onError: (error: Error) => errors.push(error),
    onComplete: (buffer: ArrayBuffer, type: string) => completed.push({ buffer, type }),
  };
  const source = fs.readFileSync(path.join(REPO_ROOT, "client/src/lib/htmlRecording.ts"), "utf8");
  const exports: { startHtmlRecording?: (target: unknown, observer: typeof callbacks, signal: AbortSignal) => Promise<{ stop(): void }> } = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
    exports, require: (id: string) => {
      assert.equal(id, "./htmlRecordingStream");
      return { createHtmlRecordingStream: async (source: unknown) => {
        assert.equal(source, stream); actions.push("compose");
        return { stream: encodedStream, release: () => { if (canvasVideo.readyState !== "ended") canvasVideo.stop(); } };
      } };
    }, window: { CropTarget: options.unsupported ? undefined : { fromElement: async (element: unknown) => { assert.equal(element, iframe); actions.push("target"); return iframe; } } },
    navigator: { mediaDevices: { getDisplayMedia: (config: { preferCurrentTab: boolean; surfaceSwitching: string }) => {
      assert.equal(config.preferCurrentTab, true); assert.equal(config.surfaceSwitching, "exclude"); actions.push("request");
      return options.pending ? new Promise((resolve) => { resolveCapture = resolve; }) : Promise.resolve(stream);
    } } },
    MediaRecorder: Encoder, Blob, Error, setTimeout, clearTimeout,
  });
  return {
    actions, notices, completed, errors, tracks, video, audio, canvasVideo, encoders, controller,
    start: () => exports.startHtmlRecording!(iframe, callbacks, controller.signal),
    resolveCapture: () => resolveCapture?.(stream),
    flush: async () => { for (let n = 0; n < 5; n++) await new Promise(setImmediate); },
  };
}

test("HTML capture requests the current tab synchronously, crops before encoding and keeps tab audio", async () => {
  const env = environment();
  const promise = env.start();
  assert.deepEqual(env.actions, ["request"], "request must preserve the original click gesture");
  const recording = await promise; await env.flush();
  assert.deepEqual(env.actions.slice(0, 3), ["request", "target", "crop"]);
  assert.equal(env.encoders[0].input.getAudioTracks().length, 1);
  recording.stop(); await env.flush();
  assert.equal(env.completed.length, 1);
  assert.ok(env.completed[0].buffer.byteLength > 0);
  assert.ok(env.tracks.every((track) => track.stops === 1));
  assert.equal(env.errors.length, 0);
  assert.equal(env.canvasVideo.stops, 1);
});

test("cancel while the browser chooser is open releases a late stream without starting recording", async () => {
  const env = environment({ pending: true });
  const promise = env.start();
  env.controller.abort(); env.resolveCapture();
  await assert.rejects(promise, { name: "AbortError" });
  assert.ok(env.tracks.every((track) => track.stops === 1));
  assert.equal(env.encoders.length, 0);
  assert.equal(env.completed.length, 0);
});

test("wrong tabs or full-screen choices never fall back to recording the surrounding application", async () => {
  for (const options of [{ wrongSurface: true }, { cropFails: true }]) {
    const env = environment(options);
    await assert.rejects(env.start(), /请选择当前标签页/);
    assert.ok(env.tracks.every((track) => track.stops === 1));
    assert.equal(env.encoders.length, 0);
  }
});

test("aborting an active recording discards video and releases screen/audio tracks", async () => {
  const env = environment();
  await env.start(); env.controller.abort(); await env.flush();
  assert.ok(env.tracks.every((track) => track.stops === 1));
  assert.equal(env.completed.length, 0);
  assert.equal(env.errors.length, 0);
});

test("ending browser sharing completes the video and silent captures explain missing audio", async () => {
  const env = environment({ audio: false });
  await env.start(); await env.flush();
  assert.match(env.notices[0], /仅录制画面/);
  env.video.end(); await env.flush();
  assert.ok(env.actions.includes("stopping"));
  assert.equal(env.completed.length, 1);
});

test("HTML capture falls back to VP9 when the preferred VP8 encoder cannot start", async () => {
  const env = environment({ failVp8: true });
  const recording = await env.start(); await env.flush(); recording.stop(); await env.flush();
  assert.equal(env.completed.length, 1);
  assert.match(env.completed[0].type, /^video\/webm;codecs=vp9/);
  assert.equal(env.errors.length, 0);
});

test("unsupported browsers do not open a screen chooser", async () => {
  const env = environment({ unsupported: true });
  await assert.rejects(env.start(), /新版 Chrome 或 Edge/);
  assert.equal(env.actions.length, 0);
});


test("HTML always records the composited video as WebM even if native MP4 encoding is available", async () => {
  const env = environment();
  const recording = await env.start(); await env.flush();
  assert.match(env.encoders[0].mimeType, /^video\/webm;codecs=vp8/);
  assert.ok(env.actions.indexOf("compose") < env.actions.findIndex((action) => action.startsWith("encode:")));
  recording.stop(); await env.flush();
  assert.equal(env.completed.length, 1);
  assert.equal(env.canvasVideo.stops, 1);
});
