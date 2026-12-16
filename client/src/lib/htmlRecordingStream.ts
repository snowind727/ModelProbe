import type { RecordingQuality } from "@shared/recordingBridge";

export interface HtmlRecordingStream { stream: MediaStream; release(): void }

/** Keep the encoder's dimensions and pixel source stable as the cropped tab changes size. */
export async function createHtmlRecordingStream(source: MediaStream, signal: AbortSignal, quality: RecordingQuality = "2k"): Promise<HtmlRecordingStream> {
  const video = document.createElement("video");
  video.muted = true; video.playsInline = true; video.autoplay = true;
  video.setAttribute("aria-hidden", "true"); video.tabIndex = -1;
  video.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
  video.srcObject = source;
  document.body.appendChild(video);
  let output: MediaStream | undefined;
  let frame = 0;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    cancelAnimationFrame(frame);
    signal.removeEventListener("abort", release);
    video.pause(); video.srcObject = null; video.remove();
    output?.getTracks().forEach((track) => { if (track.readyState !== "ended") track.stop(); });
  };
  signal.addEventListener("abort", release, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    await Promise.race([
      video.play(),
      new Promise<never>((_, reject) => {
        rejectAbort = () => reject(new DOMException("录制已取消", "AbortError"));
        signal.addEventListener("abort", rejectAbort, { once: true });
        timer = setTimeout(() => reject(new Error("录制画面未就绪，请重新开始录制")), 15_000);
      }),
    ]);
    signal.throwIfAborted();
    if (!video.videoWidth || !video.videoHeight) throw new Error("未收到有效的预览画面，请重新开始录制");
    const is4k = quality === "4k";
    const maxLong = is4k ? 3840 : 2560;
    const maxShort = is4k ? 2160 : 1440;
    const rawScale = Math.min(maxLong / Math.max(video.videoWidth, video.videoHeight), maxShort / Math.min(video.videoWidth, video.videoHeight));
    const scale = is4k ? rawScale : Math.min(1, rawScale);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, Math.round(video.videoWidth * scale / 2) * 2);
    canvas.height = Math.max(2, Math.round(video.videoHeight * scale / 2) * 2);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context || typeof canvas.captureStream !== "function") throw new Error("当前浏览器不支持预览画面录制");
    context.imageSmoothingEnabled = true;
    try { context.imageSmoothingQuality = "high"; } catch { /* ignore */ }
    const draw = () => {
      if (released) return;
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        const wRatio = canvas.width / video.videoWidth, hRatio = canvas.height / video.videoHeight;
        const width = wRatio <= hRatio ? canvas.width : (video.videoWidth * canvas.height) / video.videoHeight;
        const height = hRatio <= wRatio ? canvas.height : (video.videoHeight * canvas.width) / video.videoWidth;
        context.fillStyle = "#000";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      }
      frame = requestAnimationFrame(draw);
    };
    draw();
    output = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...source.getAudioTracks()]);
    return { stream: output, release };
  } catch (error) {
    release();
    throw error;
  } finally {
    clearTimeout(timer);
    if (rejectAbort) signal.removeEventListener("abort", rejectAbort);
  }
}
