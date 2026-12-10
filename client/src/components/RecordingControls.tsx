import { Circle, Download, LoaderCircle, Square } from "lucide-react";
import type { CanvasRecording } from "../lib/useCanvasRecording";

export function RecordingControls({ recording, onStart, disabled, kind = "canvas" }: { recording: CanvasRecording; onStart: () => void; disabled?: boolean; kind?: "canvas" | "html" }) {
  const active = recording.phase === "recording";
  const canCancel = recording.phase === "starting" || recording.phase === "awaiting";
  const waiting = recording.phase === "stopping" || recording.isBusy;
  const duration = `${Math.floor(recording.elapsed / 60).toString().padStart(2, "0")}:${(recording.elapsed % 60).toString().padStart(2, "0")}`;
  const label = active ? `结束录制 ${duration}` : recording.phase === "starting" ? "准备中 · 取消"
    : recording.phase === "awaiting" ? "等待点击 · 取消"
    : recording.phase === "stopping" ? "结束录制…" : recording.phase === "processing" ? "生成 MP4…"
      : recording.phase === "saving" ? "保存中…" : "录制 MP4";
  return <div className="flex flex-wrap items-center gap-2" data-export-ignore="true">
    <button type="button" disabled={disabled || waiting} onClick={active ? recording.stop : canCancel ? recording.cancelStart : onStart}
      title={kind === "html" ? "录制 HTML 预览画面和标签页声音；请选择当前标签页" : "录制 3D 画布和已开启的场景声音；请先打开场景声音开关"}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors disabled:opacity-40 ${active
        ? "border-rose-500 bg-rose-500 text-white hover:bg-rose-600" : "border-line text-fg-muted hover:border-fg-faint hover:text-fg-strong"}`}>
      {waiting ? <LoaderCircle size={12} className="animate-spin" /> : active ? <Square size={11} /> : <Circle size={12} className="text-rose-500" />}
      {label}
    </button>
    {recording.hasVideo && !recording.isCapturing && !recording.isBusy && <button type="button" onClick={() => void recording.save()}
      className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs text-accent-text hover:border-accent">
      <Download size={12} /> 保存 MP4
    </button>}
    {(recording.error || recording.notice) && <span role={recording.error ? "alert" : "status"}
      className={`max-w-72 text-[11px] leading-4 ${recording.error ? "text-rose-600 dark:text-rose-300" : "text-fg-muted"}`}>
      {recording.error || recording.notice}
    </span>}
  </div>;
}
