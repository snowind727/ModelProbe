import type { RecordingQuality } from "@shared/recordingBridge";
import { createHtmlRecordingStream, type HtmlRecordingStream } from "./htmlRecordingStream";

interface HtmlRecordingCallbacks {
  onStarted(): void;
  onStopping(): void;
  onNotice(message: string): void;
  onLimit(): void;
  onComplete(buffer: ArrayBuffer, mimeType: string): void;
  onError(error: Error): void;
}
export interface HtmlRecording { stop(): void }

type RegionTrack = MediaStreamTrack & { cropTo?: (target: unknown) => Promise<void> };

/** Capture the composited HTML viewport, including DOM/CSS animations and interactions. */
export async function startHtmlRecording(
  iframe: HTMLIFrameElement, callbacks: HtmlRecordingCallbacks, signal: AbortSignal, quality: RecordingQuality = "2k",
): Promise<HtmlRecording> {
  const crop = (window as Window & { CropTarget?: { fromElement(element: Element): Promise<unknown> } }).CropTarget;
  if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === "undefined" || !crop) {
    throw new Error("当前浏览器不支持 HTML 局部录制，请使用新版 Chrome 或 Edge");
  }
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let composed: HtmlRecordingStream | undefined;
  let encoderTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const chunks: Blob[] = [];
  let bytes = 0;
  const stopTracks = () => { stream?.getTracks().forEach((track) => { if (track.readyState !== "ended") track.stop(); }); };
  const release = () => {
    clearTimeout(encoderTimer);
    signal.removeEventListener("abort", abort);
    stream?.getVideoTracks().forEach((track) => track.removeEventListener("ended", stop));
    composed?.release();
    stopTracks();
  };
  const abort = () => {
    cancelled = true;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    release();
  };
  const stop = () => {
    if (cancelled || !recorder || recorder.state === "inactive") return;
    callbacks.onStopping();
    recorder.stop();
  };
  const fail = (cause: unknown) => {
    if (cancelled) return;
    abort();
    callbacks.onError(cause instanceof Error ? cause : new Error(String(cause)));
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    // Keep this call before any await so the browser sees the original button gesture.
    const options: DisplayMediaStreamOptions & { preferCurrentTab: boolean; selfBrowserSurface: string; surfaceSwitching: string } = {
      video: { displaySurface: "browser", width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30, max: 30 } }, audio: true,
      preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude",
    };
    stream = await navigator.mediaDevices.getDisplayMedia(options);
    signal.throwIfAborted();
    const track = stream.getVideoTracks()[0] as RegionTrack | undefined;
    if (!track?.cropTo) throw new Error("当前浏览器不支持局部页面录制，请使用新版 Chrome 或 Edge");
    if (track.getSettings().displaySurface && track.getSettings().displaySurface !== "browser") {
      throw new Error("请选择当前标签页，以录制 HTML 预览区域");
    }
    const target = await crop.fromElement(iframe);
    signal.throwIfAborted();
    try { await track.cropTo(target); }
    catch { throw new Error("请选择当前标签页，以录制 HTML 预览区域"); }
    signal.throwIfAborted();
    if (track.readyState === "ended") throw new Error("标签页共享已结束，请重新开始录制");
    composed = await createHtmlRecordingStream(stream, signal, quality);
    signal.throwIfAborted();
    const hasAudio = composed.stream.getAudioTracks().length > 0;
    // Browser-native H.264 can corrupt cropped high-DPI tab frames on macOS.
    // Encode a fixed-size Canvas as WebM; the server produces the final H.264/AAC MP4.
    const formats = hasAudio
      ? ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"]
      : ["video/webm;codecs=vp8", "video/webm;codecs=vp9", "video/webm"];
    const videoBitsPerSecond = quality === "4k" ? 35_000_000 : 20_000_000;
    const startEncoder = (from: number) => {
      let current: MediaRecorder | undefined, index = from;
      for (; index < formats.length; index++) {
        if (!MediaRecorder.isTypeSupported(formats[index])) continue;
        try { current = new MediaRecorder(composed!.stream, { mimeType: formats[index], videoBitsPerSecond, audioBitsPerSecond: 192_000 }); break; }
        catch { /* Try the next browser-supported encoder. */ }
      }
      if (!current) throw new Error("当前浏览器没有可用的视频编码器");
      const encoder = current;
      recorder = encoder; chunks.length = 0; bytes = 0;
      const retry = (cause: unknown) => {
        if (cancelled || recorder !== encoder) return;
        clearTimeout(encoderTimer);
        recorder = undefined;
        if (encoder.state !== "inactive") encoder.stop();
        if (!bytes && index + 1 < formats.length) {
          callbacks.onNotice("正在切换兼容的视频编码，请稍候");
          try { startEncoder(index + 1); } catch (error) { fail(error); }
        } else fail(cause);
      };
      encoder.onstart = () => {
        if (cancelled || recorder !== encoder) return;
        clearTimeout(encoderTimer);
        callbacks.onStarted();
        if (!hasAudio) callbacks.onNotice("未捕获到标签页声音，本次仅录制画面");
      };
      encoder.ondataavailable = (event) => {
        if (cancelled || recorder !== encoder || !event.data.size) return;
        chunks.push(event.data); bytes += event.data.size;
        if (bytes >= 256 * 1024 * 1024 && encoder.state !== "inactive") { callbacks.onLimit(); stop(); }
      };
      encoder.onerror = () => retry(new Error("视频编码失败，请重试录制"));
      encoder.onstop = async () => {
        if (cancelled || recorder !== encoder) return;
        release();
        try {
          const mimeType = encoder.mimeType || chunks[0]?.type || "video/webm";
          const blob = new Blob(chunks, { type: mimeType });
          if (!blob.size) throw new Error("没有捕获到视频帧，请等待预览加载完成后重试");
          const buffer = await blob.arrayBuffer();
          if (!cancelled && !signal.aborted) callbacks.onComplete(buffer, mimeType);
        } catch (error) { fail(error); }
      };
      encoderTimer = setTimeout(() => retry(new Error("视频编码器初始化超时")), 6000);
      try { encoder.start(1000); } catch (error) { retry(error); }
    };
    track.addEventListener("ended", stop);
    startEncoder(0);
    return { stop };
  } catch (error) {
    release();
    throw error;
  }
}
