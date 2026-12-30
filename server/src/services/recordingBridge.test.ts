import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { buildRecordingBridge } from "../../../shared/recordingBridge";

function bridgeEnvironment(options: { mp4?: boolean; missingCanvas?: boolean; audio?: boolean; coldAudio?: boolean; failMp4?: boolean } = {}) {
  const handlers = new Map<string, (event?: unknown) => void>();
  const messages: Array<{ type: string; mimeType?: string; buffer?: ArrayBuffer; message?: string; session?: string }> = [];
  const events: Array<{ type: string; detail?: { active?: boolean } }> = [];
  const recorders: Recorder[] = [];
  let stoppedTracks = 0;
  let capturedCanvas = "";
  let audioUnlocked = !options.coldAudio;
  let now = Date.now();
  const buttons: Array<{ textContent: string; style: { cssText: string }; removed: boolean; onclick?: (event: { stopPropagation(): void }) => void; remove(): void }> = [];
  type Track = { kind: string; stopped: boolean; stop(): void };
  const track = (kind: string): Track => ({ kind, stopped: false, stop() { this.stopped = true; stoppedTracks += 1; } });
  const tracks = [track("video")];
  const stream = {
    getTracks: () => tracks, getAudioTracks: () => tracks.filter((item) => item.kind === "audio"),
    getVideoTracks: () => tracks.filter((item) => item.kind === "video"), addTrack: (value: Track) => tracks.push(value),
  };
  type CaptureStream = typeof stream;
  const audioContexts: AudioContext[] = [];
  class AudioNode {
    connections: Array<{ destination: AudioNode; output: number }> = [];
    constructor(readonly context: AudioContext) {}
    connect(destination: AudioNode, output = 0) {
      if (!this.connections.some((item) => item.destination === destination && item.output === output)) this.connections.push({ destination, output });
      return destination;
    }
    disconnect(destination?: AudioNode | number, output?: number) {
      if (destination == null) this.connections = [];
      else this.connections = this.connections.filter((item) => typeof destination === "number" ? item.output !== destination
        : item.destination !== destination || (output != null && item.output !== output));
    }
  }
  class AudioContext {
    destination = new AudioNode(this);
    state = options.coldAudio ? "suspended" : "running";
    sourceNodes: AudioNode[] = [];
    listeners: Array<() => void> = [];
    constructor() { audioContexts.push(this); }
    createMediaStreamDestination() {
      const audioTrack = track("audio");
      return Object.assign(new AudioNode(this), { stream: { getTracks: () => [audioTrack], getAudioTracks: () => [audioTrack] } });
    }
    createMediaStreamSource(_stream: unknown) { const node = new AudioNode(this); this.sourceNodes.push(node); return node; }
    addEventListener(_type: string, callback: () => void) { this.listeners.push(callback); }
    removeEventListener(_type: string, callback: () => void) { this.listeners = this.listeners.filter((item) => item !== callback); }
    resume() {
      if (!audioUnlocked) return new Promise<void>(() => {});
      this.state = "running"; this.listeners.forEach((callback) => callback()); return Promise.resolve();
    }
    close() { this.state = "closed"; this.listeners.forEach((callback) => callback()); return Promise.resolve(); }
  }
  const canvas = (id: string, width: number, height: number) => ({
    width, height, getBoundingClientRect: () => ({ width, height }),
    captureStream: (fps: number) => { assert.equal(fps, 30); capturedCanvas = id; return stream; },
  });
  class Recorder {
    static isTypeSupported(type: string) { return options.failMp4 || (options.mp4 === false ? type.startsWith("video/webm") : type.startsWith("video/mp4")); }
    state = "inactive";
    mimeType: string;
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => Promise<void>;
    onstart?: () => void;
    onerror?: (event?: { error: Error }) => void;
    constructor(readonly stream: CaptureStream, config: { mimeType: string }) { this.mimeType = config.mimeType; recorders.push(this); }
    start() {
      this.state = "recording";
      queueMicrotask(() => {
        if (options.failMp4 && this.mimeType.startsWith("video/mp4")) this.onerror?.({ error: new Error("Cold MP4 encoder failure") });
        else this.onstart?.();
      });
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }) });
      void this.onstop?.();
    }
  }
  const parent = { postMessage: (message: typeof messages[number]) => { messages.push(message); } };
  const window = {
    parent, addEventListener: (type: string, callback: (event?: unknown) => void) => handlers.set(type, callback),
    dispatchEvent: (event: { type: string; detail?: { active?: boolean } }) => { events.push(event); return true; },
    ...(options.audio ? { AudioNode, AudioContext } : {}),
  };
  vm.runInNewContext(buildRecordingBridge("channel").slice(8, -9), {
    window, document: {
      querySelectorAll: () => options.missingCanvas ? [] : [canvas("small", 20, 20), canvas("scene", 640, 480)],
      createElement: () => ({ textContent: "", style: { cssText: "" }, removed: false, remove() { this.removed = true; } }),
      body: { appendChild: (button: typeof buttons[number]) => { buttons.push(button); } },
    },
    MediaRecorder: Recorder, Blob, ArrayBuffer, Uint8Array,
    CustomEvent: class { constructor(readonly type: string, readonly init?: { detail?: { active?: boolean } }) {} get detail() { return this.init?.detail; } },
    Date: { now: () => now }, queueMicrotask,
    requestAnimationFrame: (callback: () => void) => setImmediate(callback),
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms).unref(), clearTimeout,
  });
  const command = (name: string, session = "session", source: unknown = parent) => handlers.get("message")?.({
    source, data: { type: "mp-recording-command", id: "channel", session, command: name },
  });
  return {
    messages, recorders, command, handlers, audioContexts, events,
    createAudioContext: () => new AudioContext(), createAudioNode: (context: AudioContext) => new AudioNode(context),
    flush: async () => { for (let index = 0; index < 8; index += 1) await new Promise(setImmediate); },
    showCanvas: () => { options.missingCanvas = false; },
    advance: (milliseconds: number) => { now += milliseconds; },
    activateAudio: () => { audioUnlocked = true; const button = buttons.at(-1); handlers.get("pointerdown")?.(); button?.onclick?.({ stopPropagation() {} }); },
    buttons,
    canvas: () => capturedCanvas, stoppedTracks: () => stoppedTracks,
  };
}

test("canvas bridge records the largest canvas in MP4 and releases tracks at stop", async () => {
  const env = bridgeEnvironment();
  env.command("start");
  await env.flush();
  assert.equal(env.canvas(), "scene");
  assert.ok(env.messages.some((message) => message.type === "mp-recording-started"));
  assert.ok(env.recorders[0].mimeType.startsWith("video/mp4"));
  env.command("stop");
  await new Promise(setImmediate);
  const complete = env.messages.find((message) => message.type === "mp-recording-complete");
  assert.ok(complete);
  assert.equal(complete.buffer?.byteLength, 4);
  assert.equal(complete.session, "session");
  assert.equal(env.stoppedTracks(), 1);
});

test("bridge falls back to WebM and ignores commands from other sources or sessions", async () => {
  const env = bridgeEnvironment({ mp4: false });
  env.command("start", "session", {});
  assert.equal(env.recorders.length, 0);
  env.command("start");
  await env.flush();
  assert.ok(env.recorders[0].mimeType.startsWith("video/webm"));
  env.command("stop", "other");
  assert.equal(env.recorders[0].state, "recording");
  env.command("cancel");
  await new Promise(setImmediate);
  assert.ok(!env.messages.some((message) => message.type === "mp-recording-complete"));
  assert.ok(env.stoppedTracks() > 0);
});

test("missing canvases time out cleanly and page exit releases the recorder", async () => {
  const missing = bridgeEnvironment({ missingCanvas: true });
  missing.command("start");
  missing.advance(21_000);
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.match(missing.messages.find((message) => message.type === "mp-recording-error")!.message!, /等待 3D 场景/);
  const env = bridgeEnvironment();
  env.command("start");
  await env.flush();
  env.handlers.get("pagehide")?.();
  assert.equal(env.recorders[0].state, "inactive");
  assert.ok(env.stoppedTracks() > 0);
});

test("Web Audio is mixed into a stable audio track, including contexts created after recording starts", async () => {
  const env = bridgeEnvironment({ audio: true });
  const first = env.createAudioContext();
  const gain = env.createAudioNode(first);
  assert.equal(gain.connect(first.destination), first.destination);
  assert.equal(gain.connections.length, 2); // 原扬声器连接＋录制旁路。
  env.command("start");
  await env.flush();
  const recorder = env.recorders[0];
  assert.equal(recorder.stream.getAudioTracks().length, 1);
  const mixer = env.audioContexts[1];
  assert.equal(mixer.sourceNodes.length, 1);
  const later = env.createAudioContext();
  env.createAudioNode(later).connect(later.destination);
  assert.equal(mixer.sourceNodes.length, 2);
  assert.equal(recorder.stream.getAudioTracks().length, 1);
  env.command("stop");
  await new Promise(setImmediate);
  assert.equal(first.state, "running");
  assert.equal(later.state, "running");
  assert.equal(mixer.state, "closed");
  assert.equal(recorder.stream.getAudioTracks()[0].stopped, true);
  assert.ok(gain.connections.some((item) => item.destination === first.destination));
});

test("disconnecting audio outputs removes their recording routes and closed contexts do not end the mix", async () => {
  const env = bridgeEnvironment({ audio: true, mp4: false });
  const context = env.createAudioContext();
  const source = env.createAudioNode(context);
  source.connect(context.destination);
  source.connect(context.destination);
  assert.equal(source.connections.length, 2);
  source.disconnect(context.destination);
  assert.equal(source.connections.length, 0);
  source.connect(context.destination);
  env.command("start");
  await env.flush();
  assert.match(env.recorders[0].mimeType, /opus/);
  const mixer = env.audioContexts[1];
  await context.close();
  assert.equal(mixer.sourceNodes[0].connections.length, 0);
  assert.equal(env.recorders[0].stream.getAudioTracks()[0].stopped, false);
  assert.equal(env.recorders[0].state, "recording");
  mixer.state = "suspended";
  env.handlers.get("pointerdown")?.();
  assert.equal(mixer.state, "running");
  env.command("cancel");
});

test("lack of audio capture capability is reported instead of silently claiming to record sound", async () => {
  const env = bridgeEnvironment();
  env.command("start");
  await env.flush();
  assert.ok(env.messages.some((message) => message.type === "mp-recording-audio-warning"));
  env.command("cancel");
});

test("the first start waits for a late canvas and duplicate startup messages do not create extra recorders", async () => {
  const env = bridgeEnvironment({ missingCanvas: true });
  env.command("start"); env.command("start");
  await env.flush();
  assert.equal(env.recorders.length, 0);
  assert.ok(!env.messages.some((message) => message.type === "mp-recording-error"));
  env.showCanvas();
  await new Promise((resolve) => setTimeout(resolve, 70));
  await env.flush();
  assert.equal(env.recorders.length, 1);
  assert.ok(env.messages.some((message) => message.type === "mp-recording-started"));
  env.command("cancel");
});

test("a suspended first-use audio context waits for a scene click instead of starting an unusable recorder", async () => {
  const env = bridgeEnvironment({ audio: true, coldAudio: true });
  env.command("start");
  await env.flush();
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(env.recorders.length, 0);
  assert.ok(env.messages.some((message) => message.type === "mp-recording-awaiting-gesture"));
  assert.equal(env.buttons.length, 1);
  env.activateAudio();
  await env.flush();
  assert.equal(env.buttons[0].removed, true);
  assert.equal(env.recorders.length, 1);
  assert.ok(env.messages.some((message) => message.type === "mp-recording-started"));
  assert.ok(!env.messages.some((message) => message.type === "mp-recording-error"));
  env.command("cancel");
});

test("a first MP4 encoder failure falls back to WebM without requiring a second recording click", async () => {
  const env = bridgeEnvironment({ failMp4: true });
  env.command("start");
  await env.flush();
  assert.equal(env.recorders.length, 3);
  assert.ok(env.recorders.at(-1)!.mimeType.startsWith("video/webm"));
  assert.ok(env.messages.some((message) => message.type === "mp-recording-retrying"));
  assert.ok(env.messages.some((message) => message.type === "mp-recording-started"));
  assert.ok(env.recorders.at(-1)!.stream.getTracks().every((track) => !track.stopped));
  env.command("stop");
  await env.flush();
  assert.ok(env.messages.find((message) => message.type === "mp-recording-complete")?.mimeType?.startsWith("video/webm"));
});

test("port-specific and zero-argument disconnect update bypass state cleanly", async () => {
  const env = bridgeEnvironment({ audio: true, mp4: false });
  const context = env.createAudioContext();
  const source = env.createAudioNode(context);
  source.connect(context.destination, 0);
  source.connect(context.destination, 1);
  assert.equal(source.connections.length, 4);
  source.disconnect(context.destination, 1);
  assert.equal(source.connections.length, 2);
  source.disconnect(0);
  assert.equal(source.connections.length, 0);
  source.connect(context.destination, 0);
  assert.equal(source.connections.length, 2);
  source.disconnect();
  assert.equal(source.connections.length, 0);
  source.connect(context.destination);
  assert.equal(source.connections.length, 2);
});

test("recording bridge preserves WebGL drawing buffer and composites transparent canvases over CSS gradients", async () => {
  const handlers = new Map<string, (event?: unknown) => void>();
  const messages: Array<{ type: string; mimeType?: string }> = [];
  const getContextCalls: Array<{ type: string; attrs: Record<string, unknown> | undefined }> = [];
  const createdCanvases: Array<{
    width: number;
    height: number;
    alphaOption?: boolean;
    fills: unknown[];
    radialGradients: Array<{ args: number[]; stops: Array<[number, string]> }>;
    linearGradients: Array<{ args: number[]; stops: Array<[number, string]> }>;
    draws: Array<{ source: unknown; args: number[] }>;
    capturedFps?: number;
  }> = [];
  let cancelledRaf = 0;
  let nextRaf = 1;
  let firedRafs = 0;
  const rafs = new Map<number, () => void>();

  class HTMLCanvasElement {
    getContext(type: string, attrs?: Record<string, unknown>) {
      getContextCalls.push({ type, attrs });
      return { type, attrs };
    }
  }

  const videoTrack = { kind: "video", stopped: false, frames: 0, requestFrame() { this.frames += 1; }, stop() { this.stopped = true; } };
  const compositeStream = {
    getTracks: () => [videoTrack],
    getAudioTracks: () => [],
    getVideoTracks: () => [videoTrack],
    addTrack: () => {},
  };

  class Recorder {
    static isTypeSupported(type: string) { return type.startsWith("video/mp4"); }
    state = "inactive";
    mimeType: string;
    ondataavailable?: (event: { data: Blob }) => void;
    onstop?: () => Promise<void>;
    onstart?: () => void;
    constructor(readonly stream: typeof compositeStream, config: { mimeType: string }) { this.mimeType = config.mimeType; }
    start() { this.state = "recording"; queueMicrotask(() => this.onstart?.()); }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }) });
      void this.onstop?.();
    }
  }

  const body = {
    appendChild() {},
    __style: {
      backgroundColor: "rgb(10, 14, 28)",
      backgroundImage: "radial-gradient(circle at 50% 45%, rgb(26, 36, 68) 0%, rgb(9, 13, 24) 100%), linear-gradient(135deg, rgb(12, 18, 34), rgb(4, 6, 14))",
    },
  };
  const sourceCanvas = Object.assign(new HTMLCanvasElement(), {
    width: 2344,
    height: 1318,
    parentElement: body,
    __style: { backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "none" },
    getBoundingClientRect: () => ({ width: 1172, height: 659 }),
    captureStream: () => { throw new Error("should composite instead of capturing raw transparent canvas"); },
  });
  const parent = { postMessage: (message: typeof messages[number]) => { messages.push(message); } };
  const window = {
    parent,
    HTMLCanvasElement,
    addEventListener: (type: string, callback: (event?: unknown) => void) => handlers.set(type, callback),
    getComputedStyle: (el: { __style?: { backgroundColor: string; backgroundImage: string } }) => el.__style ?? { backgroundColor: "transparent", backgroundImage: "none" },
  };

  vm.runInNewContext(buildRecordingBridge("channel", "#0b0f17").slice(8, -9), {
    window,
    document: {
      body,
      documentElement: { __style: { backgroundColor: "transparent", backgroundImage: "none" } },
      querySelectorAll: () => [sourceCanvas],
      createElement: (tag: string) => {
        if (tag !== "canvas") return { textContent: "", style: { cssText: "" }, remove() {} };
        const record: typeof createdCanvases[number] = {
          width: 0, height: 0, fills: [], radialGradients: [], linearGradients: [], draws: [],
        };
        createdCanvases.push(record);
        return {
          get width() { return record.width; },
          set width(v: number) { record.width = v; },
          get height() { return record.height; },
          set height(v: number) { record.height = v; },
          getContext(_type: string, attrs?: { alpha?: boolean }) {
            record.alphaOption = attrs?.alpha;
            return {
              fillStyle: "",
              imageSmoothingEnabled: false,
              imageSmoothingQuality: "",
              save() {},
              restore() {},
              translate() {},
              scale() {},
              createRadialGradient(...args: number[]) {
                const entry = { args, stops: [] as Array<[number, string]> };
                record.radialGradients.push(entry);
                return { addColorStop(pos: number, color: string) { entry.stops.push([pos, color]); } };
              },
              createLinearGradient(...args: number[]) {
                const entry = { args, stops: [] as Array<[number, string]> };
                record.linearGradients.push(entry);
                return { addColorStop(pos: number, color: string) { entry.stops.push([pos, color]); } };
              },
              fillRect() { record.fills.push(this.fillStyle); },
              drawImage(source: unknown, ...args: number[]) { record.draws.push({ source, args }); },
            };
          },
          captureStream(fps: number) { record.capturedFps = fps; return compositeStream; },
        };
      },
    },
    MediaRecorder: Recorder, Blob, ArrayBuffer, Uint8Array, Date, queueMicrotask,
    requestAnimationFrame: (callback: () => void) => {
      const id = nextRaf++;
      rafs.set(id, callback);
      if (firedRafs++ < 6) {
        setImmediate(() => {
          if (!rafs.delete(id)) return;
          callback();
        });
      }
      return id;
    },
    cancelAnimationFrame: (id: number) => { if (rafs.delete(id)) cancelledRaf += 1; },
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms).unref(), clearTimeout,
  });

  // WebGL contexts created after bridge injection automatically preserve their drawing buffer.
  const webglCanvas = new HTMLCanvasElement();
  webglCanvas.getContext("webgl2", { alpha: true, antialias: true });
  webglCanvas.getContext("2d", { alpha: false });
  assert.deepEqual({ type: getContextCalls[0].type, attrs: { ...getContextCalls[0].attrs } }, { type: "webgl2", attrs: { alpha: true, antialias: true, preserveDrawingBuffer: true } });
  assert.deepEqual({ type: getContextCalls[1].type, attrs: { ...getContextCalls[1].attrs } }, { type: "2d", attrs: { alpha: false } });

  handlers.get("message")?.({ source: parent, data: { type: "mp-recording-command", id: "channel", session: "s1", command: "start" } });
  for (let i = 0; i < 8; i += 1) await new Promise(setImmediate);

  assert.equal(createdCanvases.length, 2); // output compositor + cached background canvas
  const [output, bg] = createdCanvases;
  assert.equal(output.width, 2344);
  assert.equal(output.height, 1318);
  assert.equal(output.alphaOption, false);
  assert.equal(output.capturedFps, 0);
  assert.ok(videoTrack.frames >= 1);
  assert.equal(bg.alphaOption, false);
  assert.ok(bg.fills.includes("rgb(10, 14, 28)"));
  assert.equal(bg.radialGradients.length, 1);
  assert.equal(bg.linearGradients.length, 1);
  assert.ok(output.draws.some((entry) => entry.source === sourceCanvas));
  assert.ok(messages.some((message) => message.type === "mp-recording-started"));

  handlers.get("message")?.({ source: parent, data: { type: "mp-recording-command", id: "channel", session: "s1", command: "stop" } });
  await new Promise(setImmediate);
  assert.ok(messages.some((message) => message.type === "mp-recording-complete"));
  assert.equal(videoTrack.stopped, true);
  assert.ok(cancelledRaf >= 1);
});

test("recording audio injects a silent keepalive source when scene audio is idle and stops it on release", async () => {
  const handlers = new Map<string, (event?: unknown) => void>();
  const messages: Array<{ type: string }> = [];
  let startedKeepalive = 0;
  let stoppedKeepalive = 0;
  let keepaliveOffset: number | undefined;
  const videoTrack = { kind: "video", stopped: false, stop() { this.stopped = true; } };
  const audioTrack = { kind: "audio", stopped: false, stop() { this.stopped = true; } };
  const tracks = [videoTrack];
  const stream = {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((item) => item.kind === "audio"),
    getVideoTracks: () => tracks.filter((item) => item.kind === "video"),
    addTrack: (value: typeof videoTrack) => tracks.push(value),
  };
  class AudioNode {
    connections: unknown[] = [];
    connect(destination: unknown) { this.connections.push(destination); return destination; }
    disconnect() { this.connections = []; }
  }
  class AudioContext {
    state = "running";
    destination = new AudioNode();
    createMediaStreamDestination() {
      return Object.assign(new AudioNode(), { stream: { getTracks: () => [audioTrack], getAudioTracks: () => [audioTrack] } });
    }
    createConstantSource() {
      const node = Object.assign(new AudioNode(), {
        offset: { value: 1 },
        start() { startedKeepalive += 1; keepaliveOffset = this.offset.value; },
        stop() { stoppedKeepalive += 1; },
      });
      return node;
    }
    resume() { return Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
  }
  class Recorder {
    static isTypeSupported(type: string) { return type.startsWith("video/mp4"); }
    state = "inactive";
    mimeType: string;
    onstart?: () => void;
    onstop?: () => Promise<void>;
    ondataavailable?: (event: { data: Blob }) => void;
    constructor(_stream: unknown, config: { mimeType: string }) { this.mimeType = config.mimeType; }
    start() { this.state = "recording"; queueMicrotask(() => this.onstart?.()); }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }) });
      void this.onstop?.();
    }
  }
  const canvas = {
    width: 640, height: 480,
    getBoundingClientRect: () => ({ width: 640, height: 480 }),
    captureStream: () => stream,
  };
  const parent = { postMessage: (message: { type: string }) => { messages.push(message); } };
  vm.runInNewContext(buildRecordingBridge("channel").slice(8, -9), {
    window: {
      parent,
      AudioNode,
      AudioContext,
      addEventListener: (type: string, callback: (event?: unknown) => void) => handlers.set(type, callback),
    },
    document: {
      querySelectorAll: () => [canvas],
      createElement: () => ({ textContent: "", style: { cssText: "" }, remove() {} }),
      body: { appendChild() {} },
    },
    MediaRecorder: Recorder, Blob, ArrayBuffer, Uint8Array, Date, queueMicrotask,
    requestAnimationFrame: (cb: () => void) => setImmediate(cb),
    setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms).unref(),
    clearTimeout,
  });

  handlers.get("message")?.({ source: parent, data: { type: "mp-recording-command", id: "channel", session: "s1", command: "start" } });
  for (let i = 0; i < 8; i += 1) await new Promise(setImmediate);
  assert.equal(startedKeepalive, 1);
  assert.equal(keepaliveOffset, 0);
  assert.ok(messages.some((message) => message.type === "mp-recording-started"));

  handlers.get("message")?.({ source: parent, data: { type: "mp-recording-command", id: "channel", session: "s1", command: "stop" } });
  await new Promise(setImmediate);
  assert.equal(stoppedKeepalive, 1);
});

test("4k recording quality scales compositor output to 4K and raises video bitrate", async () => {
  const handlers = new Map<string, (event?: unknown) => void>();
  const recorderConfigs: Array<{ mimeType: string; videoBitsPerSecond?: number }> = [];
  const createdCanvases: Array<{ width: number; height: number }> = [];
  const videoTrack = { kind: "video", stopped: false, stop() { this.stopped = true; } };
  const stream = {
    getTracks: () => [videoTrack],
    getAudioTracks: () => [],
    getVideoTracks: () => [videoTrack],
    addTrack: () => {},
  };
  class Recorder {
    static isTypeSupported(type: string) { return type.startsWith("video/mp4"); }
    state = "inactive";
    mimeType: string;
    onstart?: () => void;
    onstop?: () => Promise<void>;
    ondataavailable?: (event: { data: Blob }) => void;
    constructor(_stream: unknown, config: { mimeType: string; videoBitsPerSecond?: number }) {
      this.mimeType = config.mimeType;
      recorderConfigs.push(config);
    }
    start() { this.state = "recording"; queueMicrotask(() => this.onstart?.()); }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }) });
      void this.onstop?.();
    }
  }
  const sourceCanvas = {
    width: 2344, height: 1318,
    getBoundingClientRect: () => ({ width: 1172, height: 659 }),
    captureStream: () => stream,
  };
  const parent = { postMessage: () => {} };
  let rafCount = 0;
  vm.runInNewContext(buildRecordingBridge("channel").slice(8, -9), {
    window: { parent, addEventListener: (type: string, cb: (event?: unknown) => void) => handlers.set(type, cb) },
    document: {
      body: { appendChild() {} },
      querySelectorAll: () => [sourceCanvas],
      createElement: (tag: string) => {
        if (tag !== "canvas") return { textContent: "", style: { cssText: "" }, remove() {} };
        const rec = { width: 0, height: 0 };
        createdCanvases.push(rec);
        return {
          get width() { return rec.width; },
          set width(v: number) { rec.width = v; },
          get height() { return rec.height; },
          set height(v: number) { rec.height = v; },
          style: { cssText: "" },
          setAttribute() {},
          remove() {},
          getContext: () => ({ fillStyle: "", fillRect() {}, drawImage() {} }),
          captureStream: () => stream,
        };
      },
    },
    MediaRecorder: Recorder, Blob, ArrayBuffer, Uint8Array, Date, queueMicrotask,
    requestAnimationFrame: (cb: () => void) => {
      if (rafCount++ < 5) setImmediate(cb);
      return rafCount;
    },
    cancelAnimationFrame: () => {},
    setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms).unref(),
    clearTimeout,
  });

  handlers.get("message")?.({ source: parent, data: { type: "mp-recording-command", id: "channel", session: "s4k", command: "start", quality: "4k" } });
  for (let i = 0; i < 8; i += 1) await new Promise(setImmediate);
  assert.equal(createdCanvases[0].width, 3840);
  assert.equal(createdCanvases[0].height, 2160);
  assert.equal(recorderConfigs[0].videoBitsPerSecond, 35000000);
  handlers.get("message")?.({ source: parent, data: { type: "mp-recording-command", id: "channel", session: "s4k", command: "cancel" } });
});


test("canvas recording keeps the preview animating in background and releases keepalive on stop or cancel", async () => {
  const env = bridgeEnvironment();
  env.command("start");
  await env.flush();
  assert.deepEqual(env.events.map((event) => [event.type, event.detail?.active]), [["mp-preview-keepalive", true]]);
  env.command("stop");
  await new Promise(setImmediate);
  assert.equal(env.events.at(-1)?.type, "mp-preview-keepalive");
  assert.equal(env.events.at(-1)?.detail?.active, false);
  assert.equal(env.events.filter((event) => event.type === "mp-preview-keepalive").length, 2);

  const cancelled = bridgeEnvironment();
  cancelled.command("start");
  await cancelled.flush();
  cancelled.command("cancel");
  await new Promise(setImmediate);
  assert.deepEqual(cancelled.events.map((event) => event.detail?.active), [true, false]);
});
