import type { RecordingQuality } from "@shared/recordingBridge";
import { useCallback, useEffect, useRef, useState } from "react";
import { startHtmlRecording, type HtmlRecording } from "./htmlRecording";
import { convertRecordingToMp4 } from "../api/client";

interface VideoWriter {
  write(blob: Blob): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
interface VideoFileHandle { createWritable(): Promise<VideoWriter> }
type SaveTarget = { kind: "file"; handle: VideoFileHandle } | { kind: "download" | "cancelled" };
type Phase = "idle" | "starting" | "awaiting" | "recording" | "stopping" | "processing" | "saving" | "ready";
export interface RecordingTarget { iframe: HTMLIFrameElement; channelId: string; kind?: "canvas" | "html"; quality?: RecordingQuality }

function fileName(label: string): string {
  const base = label.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/[.\s]+$/, "").slice(0, 100) || "预览画面";
  return `${base}-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.mp4`;
}

export function useCanvasRecording(label: string) {
  const [phase, setPhaseState] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [hasVideo, setHasVideo] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [quality, setQualityState] = useState<RecordingQuality>("2k");
  const qualityRef = useRef<RecordingQuality>("2k");
  const phaseRef = useRef<Phase>("idle");
  const active = useRef<{ window: Window; iframe: HTMLIFrameElement; source: string; channelId: string; session: string; quality: RecordingQuality } | null>(null);
  const htmlCapture = useRef<{ controller: AbortController; recording?: HtmlRecording } | null>(null);
  const raw = useRef<Blob | null>(null);
  const mp4 = useRef<Blob | null>(null);
  const name = useRef("recording.mp4");
  const destination = useRef<Promise<SaveTarget> | null>(null);
  const startedAt = useRef(0);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startupRetry = useRef<ReturnType<typeof setInterval> | null>(null);
  const pickerPending = useRef(false);
  const pickerSettledAt = useRef(0);
  const conversion = useRef<AbortController | null>(null);
  const writer = useRef<VideoWriter | null>(null);
  const generation = useRef(0);
  const disposed = useRef(false);
  const urls = useRef(new Set<string>());

  const setPhase = useCallback((value: Phase) => { phaseRef.current = value; if (!disposed.current) setPhaseState(value); }, []);
  const setQuality = useCallback((value: RecordingQuality) => {
    if (!["idle", "ready"].includes(phaseRef.current)) return;
    qualityRef.current = value;
    if (!disposed.current) setQualityState(value);
  }, []);
  const clearTimer = useCallback(() => { if (timeout.current) clearTimeout(timeout.current); timeout.current = null; }, []);
  const clearStartupRetry = useCallback(() => { if (startupRetry.current) clearInterval(startupRetry.current); startupRetry.current = null; }, []);
  const command = useCallback((value: "start" | "stop" | "cancel") => {
    const html = htmlCapture.current;
    if (html) {
      if (value === "stop") html.recording?.stop();
      if (value === "cancel") { html.controller.abort(); htmlCapture.current = null; }
      return;
    }
    const target = active.current;
    target?.window.postMessage(
      value === "start"
        ? { type: "mp-recording-command", id: target.channelId, session: target.session, command: value, quality: target.quality }
        : { type: "mp-recording-command", id: target.channelId, session: target.session, command: value },
      "*",
    );
  }, []);
  const chooseDestination = useCallback((): Promise<SaveTarget> => {
    const picker = (window as Window & {
      showSaveFilePicker?: (options: {
        suggestedName: string; types: Array<{ description: string; accept: Record<string, string[]> }>;
      }) => Promise<VideoFileHandle>;
    }).showSaveFilePicker;
    if (!picker) return Promise.resolve({ kind: "download" });
    pickerPending.current = true;
    try {
      return picker.call(window, {
        suggestedName: name.current,
        types: [{ description: "MP4 视频", accept: { "video/mp4": [".mp4"] } }],
      }).then((handle): SaveTarget => ({ kind: "file", handle })).catch((cause: unknown): SaveTarget => {
        if (cause && typeof cause === "object" && "name" in cause && cause.name === "AbortError") return { kind: "cancelled" };
        return { kind: "download" };
      }).finally(() => { pickerPending.current = false; pickerSettledAt.current = Date.now(); });
    } catch { pickerPending.current = false; pickerSettledAt.current = Date.now(); return Promise.resolve({ kind: "download" }); }
  }, []);

  const prepareMp4 = useCallback(async (runGen: number): Promise<Blob> => {
    if (mp4.current) return mp4.current;
    if (!raw.current) throw new Error("还没有可保存的视频");
    // MP4 容器也可能承载 VP9/Opus，统一转为 H.264/AAC，不能仅依据 MIME 跳过转换。
    setPhase("processing");
    const controller = new AbortController();
    conversion.current = controller;
    try {
      const converted = await convertRecordingToMp4(raw.current, controller.signal);
      if (disposed.current || runGen !== generation.current) return converted;
      mp4.current = converted;
      raw.current = null;
      return converted;
    } finally {
      if (conversion.current === controller) conversion.current = null;
    }
  }, [setPhase]);

  const writeVideo = useCallback(async (blob: Blob, target: SaveTarget, runGen: number) => {
    if (disposed.current || runGen !== generation.current) return;
    if (target.kind === "cancelled") {
      setPhase("ready"); setNotice("录制已结束，视频仍可保存"); return;
    }
    setPhase("saving");
    if (target.kind === "file") {
      const writable = await target.handle.createWritable();
      if (disposed.current || runGen !== generation.current) { await writable.abort().catch(() => {}); return; }
      writer.current = writable;
      try {
        await writable.write(blob);
        await writable.close();
      } catch (cause) {
        await writable.abort().catch(() => {});
        throw cause;
      } finally {
        if (writer.current === writable) writer.current = null;
      }
      if (!disposed.current && runGen === generation.current) setNotice("MP4 视频已保存");
    } else {
      const url = URL.createObjectURL(blob);
      urls.current.add(url);
      const link = document.createElement("a");
      link.href = url; link.download = name.current;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => { URL.revokeObjectURL(url); urls.current.delete(url); }, 60_000);
      setNotice("MP4 已交给浏览器下载，可在浏览器设置中开启每次询问保存位置");
    }
    if (!disposed.current && runGen === generation.current) setPhase("ready");
  }, [setPhase]);

  const finish = useCallback(async (buffer: ArrayBuffer, mimeType: string) => {
    const runGen = generation.current;
    raw.current = new Blob([buffer], { type: mimeType });
    mp4.current = null;
    setHasVideo(true);
    setPhase("processing");
    try {
      const blob = await prepareMp4(runGen);
      if (disposed.current || runGen !== generation.current) return;
      const target = destination.current;
      destination.current = null;
      if (target) await writeVideo(blob, await target, runGen);
      else { setPhase("ready"); setNotice("录制已结束，点击保存 MP4 选择保存位置"); }
    } catch (cause) {
      if (!disposed.current && runGen === generation.current) {
        setError(cause instanceof Error ? cause.message : "视频保存失败");
        setPhase("ready");
      }
    }
  }, [prepareMp4, setPhase, writeVideo]);

  const armTimeout = useCallback((milliseconds: number) => {
    clearTimer();
    const check = () => {
      if (phaseRef.current === "stopping" && (pickerPending.current || Date.now() - pickerSettledAt.current < 5000)) {
        timeout.current = setTimeout(check, milliseconds);
        return;
      }
      clearStartupRetry();
      command("cancel"); active.current = null;
      setError("录制没有响应，请等待场景加载完成后重试"); setPhase("idle");
    };
    timeout.current = setTimeout(check, milliseconds);
  }, [clearStartupRetry, clearTimer, command, setPhase]);

  const start = useCallback((target: RecordingTarget | null) => {
    if (!["idle", "ready"].includes(phaseRef.current)) return;
    if (!target?.iframe.contentWindow) { setError("请先打开可录制的预览"); return; }
    generation.current += 1;
    setError(""); setNotice(""); setHasVideo(false); setElapsed(0);
    raw.current = null; mp4.current = null; destination.current = null;
    name.current = fileName(label);
    const chosenQuality = target.quality ?? qualityRef.current;
    active.current = {
      window: target.iframe.contentWindow, channelId: target.channelId,
      iframe: target.iframe, source: target.iframe.srcdoc,
      session: typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
      quality: chosenQuality,
    };
    setPhase("starting");
    if (target.kind === "html") {
      const runGen = generation.current;
      const controller = new AbortController();
      const capture: { controller: AbortController; recording?: HtmlRecording } = { controller };
      htmlCapture.current = capture;
      const current = () => !disposed.current && generation.current === runGen && !controller.signal.aborted;
      const failed = (cause: unknown) => {
        if (!current()) return;
        clearTimer(); htmlCapture.current = null; active.current = null;
        const name = cause && typeof cause === "object" && "name" in cause ? cause.name : "";
        setError(name === "NotAllowedError" || name === "AbortError"
          ? "未开始录制，请在浏览器弹窗中选择当前标签页后重试"
          : cause instanceof Error ? cause.message : "录制失败");
        setPhase("idle");
      };
      setNotice("请选择当前标签页，开始录制预览区域");
      armTimeout(120_000);
      void startHtmlRecording(target.iframe, {
        onStarted: () => { if (current()) { clearTimer(); setNotice(""); startedAt.current = Date.now(); setPhase("recording"); } },
        onStopping: () => { if (current()) { setPhase("stopping"); armTimeout(20_000); } },
        onNotice: (message) => { if (current()) setNotice(message); },
        onLimit: () => { if (current()) setNotice("录制达到 256 MB，已自动结束，请保存视频"); },
        onComplete: (buffer, mimeType) => {
          if (!current()) return;
          clearTimer(); htmlCapture.current = null; active.current = null;
          void finish(buffer, mimeType);
        },
        onError: failed,
      }, controller.signal, chosenQuality).then((recording) => {
        if (!current()) { controller.abort(); return; }
        capture.recording = recording;
      }).catch(failed);
      return;
    }
    command("start"); armTimeout(45_000);
    clearStartupRetry();
    startupRetry.current = setInterval(() => command("start"), 300);
  }, [armTimeout, clearStartupRetry, clearTimer, command, finish, label, setPhase]);

  const cancelStart = useCallback(() => {
    if (phaseRef.current !== "starting" && phaseRef.current !== "awaiting") return;
    clearTimer(); clearStartupRetry(); command("cancel"); active.current = null;
    setNotice(""); setError(""); setPhase("idle");
  }, [clearStartupRetry, clearTimer, command, setPhase]);

  const stop = useCallback(() => {
    if (phaseRef.current !== "recording") return;
    setPhase("stopping"); command("stop"); armTimeout(20_000);
    // 保存对话框需要用户手势，必须在点击“结束”时调用，而非异步编码完成后。
    destination.current = chooseDestination();
  }, [armTimeout, chooseDestination, command, setPhase]);

  const save = useCallback(async () => {
    if ((!raw.current && !mp4.current) || !["idle", "ready"].includes(phaseRef.current)) return;
    const runGen = generation.current;
    setError("");
    const target = await chooseDestination();
    if (disposed.current || runGen !== generation.current) return;
    if (target.kind === "cancelled") {
      setPhase("ready"); setNotice("录制已结束，视频仍可保存"); return;
    }
    setPhase("processing");
    try { await writeVideo(await prepareMp4(runGen), target, runGen); }
    catch (cause) {
      if (!disposed.current && runGen === generation.current) {
        setError(cause instanceof Error ? cause.message : "视频保存失败"); setPhase("ready");
      }
    }
  }, [chooseDestination, prepareMp4, setPhase, writeVideo]);

  const reset = useCallback(() => {
    generation.current += 1;
    clearTimer(); clearStartupRetry(); command("cancel"); active.current = null;
    destination.current = null;
    conversion.current?.abort(); conversion.current = null;
    void writer.current?.abort().catch(() => {}); writer.current = null;
    raw.current = null; mp4.current = null;
    setHasVideo(false); setElapsed(0); setError(""); setNotice(""); setPhase("idle");
  }, [clearStartupRetry, clearTimer, command, setPhase]);

  useEffect(() => {
    disposed.current = false;
    function onMessage(event: MessageEvent) {
      const target = active.current;
      const data = event.data as { type?: string; id?: string; session?: string; message?: string; buffer?: unknown; mimeType?: string } | null;
      if (!target || event.source !== target.window || !data || data.id !== target.channelId || data.session !== target.session) return;
      if (data.type === "mp-recording-preparing" || data.type === "mp-recording-retrying") {
        clearStartupRetry(); setPhase("starting"); armTimeout(30_000);
        setNotice(data.message || "正在准备场景画面和声音…");
      } else if (data.type === "mp-recording-awaiting-gesture") {
        clearTimer(); clearStartupRetry(); setPhase("awaiting");
        setNotice(data.message || "请点击场景画面，启用首次有声录制");
      } else if (data.type === "mp-recording-started") {
        clearTimer(); clearStartupRetry(); setNotice(""); startedAt.current = Date.now(); setPhase("recording");
      } else if (data.type === "mp-recording-error") {
        clearTimer(); clearStartupRetry(); command("cancel"); active.current = null;
        setError(data.message || "录制失败"); setPhase("idle");
      } else if (data.type === "mp-recording-limit") {
        setNotice(data.message || "已自动结束录制，请保存视频"); setPhase("stopping"); armTimeout(20_000);
      } else if (data.type === "mp-recording-audio-warning") {
        setNotice(data.message || "当前页面音频无法捕获，本次仅录制画面");
      } else if (data.type === "mp-recording-complete") {
        clearTimer(); clearStartupRetry(); active.current = null;
        if (!(data.buffer instanceof ArrayBuffer) || !data.buffer.byteLength || data.buffer.byteLength > 300 * 1024 * 1024
          || !data.mimeType || !/^video\/(mp4|webm)(;|$)/i.test(data.mimeType)) {
          setError("录制返回的视频数据无效"); setPhase("idle"); return;
        }
        void finish(data.buffer, data.mimeType);
      }
    }
    window.addEventListener("message", onMessage);
    return () => {
      disposed.current = true;
      window.removeEventListener("message", onMessage);
      clearTimer(); clearStartupRetry(); command("cancel"); active.current = null;
      conversion.current?.abort();
      void writer.current?.abort().catch(() => {});
      for (const url of urls.current) URL.revokeObjectURL(url);
      urls.current.clear();
    };
  }, [armTimeout, clearStartupRetry, clearTimer, command, finish, setPhase]);

  const isCapturing = phase === "starting" || phase === "awaiting" || phase === "recording" || phase === "stopping";

  useEffect(() => {
    if (!isCapturing) return;
    const tick = () => {
      const current = phaseRef.current;
      if (current !== "starting" && current !== "awaiting" && current !== "recording" && current !== "stopping") return;
      const target = active.current;
      if (!target?.iframe.isConnected || target.iframe.srcdoc !== target.source) {
        clearTimer(); clearStartupRetry(); command("cancel"); active.current = null;
        setError("预览已关闭或重新加载，录制已停止"); setPhase("idle"); return;
      }
      if (current === "recording") setElapsed(Math.floor((Date.now() - startedAt.current) / 1000));
    };
    tick(); const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [clearStartupRetry, clearTimer, command, isCapturing, setPhase]);

  return {
    phase, elapsed, hasVideo, error, notice, quality, setQuality, start, stop, save, cancelStart, reset,
    isCapturing,
    isBusy: phase === "processing" || phase === "saving",
  };
}

export type CanvasRecording = ReturnType<typeof useCanvasRecording>;
