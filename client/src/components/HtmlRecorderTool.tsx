import {
  type CaptureKind,
  deriveRecordingLabel,
  detectHtmlCaptureMode,
  isSupportedHtmlFile,
  MAX_HTML_FILE_BYTES,
} from "@shared/htmlTool";
import {
  Code2,
  Eye,
  FileCode2,
  FolderOpen,
  Maximize2,
  Minimize2,
  RotateCw,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type DragEvent } from "react";
import { fmtFileSize } from "../lib/attachments";
import { useCanvasRecording } from "../lib/useCanvasRecording";
import { RecordingControls } from "./RecordingControls";
import { VisualStage } from "./VisualStage";

interface LoadedHtml {
  id: number;
  name: string;
  size: number;
  code: string;
  renderMode: "3d" | "html";
}

type AspectPreset = "auto" | "16:9" | "4:3" | "1:1" | "9:16";

const ASPECT_OPTIONS: Array<{ id: AspectPreset; label: string; w?: number; h?: number }> = [
  { id: "auto", label: "自适应" },
  { id: "16:9", label: "16:9", w: 16, h: 9 },
  { id: "4:3", label: "4:3", w: 4, h: 3 },
  { id: "1:1", label: "1:1", w: 1, h: 1 },
  { id: "9:16", label: "9:16", w: 9, h: 16 },
];

export function HtmlRecorderTool({
  active = true,
  onRecordingChange,
}: {
  active?: boolean;
  onRecordingChange?: (recording: CaptureKind | null) => void;
}) {
  const [doc, setDoc] = useState<LoadedHtml | null>(null);
  const [captureKind, setCaptureKind] = useState<CaptureKind>("canvas");
  const [aspect, setAspect] = useState<AspectPreset>("auto");
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [sourceDraft, setSourceDraft] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState("");

  const nextIdRef = useRef(1);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const channelId = useId();

  const recordingLabel = useMemo(
    () => (doc ? deriveRecordingLabel(doc.name, doc.code) : "3D场景录制"),
    [doc],
  );
  const recording = useCanvasRecording(recordingLabel);
  const resetRecording = recording.reset;
  const locked = recording.isCapturing || recording.isBusy;

  useLayoutEffect(() => {
    onRecordingChange?.(recording.isCapturing ? captureKind : null);
  }, [onRecordingChange, recording.isCapturing, captureKind]);

  useEffect(() => {
    if (!expanded) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !recording.isCapturing) {
        setExpanded(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded, recording.isCapturing]);

  const loadHtmlFile = useCallback(async (file: File) => {
    if (locked) {
      setFileError("正在录制或导出，请完成后再导入");
      return;
    }
    if (!isSupportedHtmlFile(file)) {
      setFileError("仅支持 .html / .htm 文件");
      return;
    }
    if (file.size > MAX_HTML_FILE_BYTES) {
      setFileError(`文件超过 20 MB（${fmtFileSize(file.size)}）`);
      return;
    }
    try {
      const code = await file.text();
      if (!code.trim()) {
        setFileError("文件内容为空");
        return;
      }
      const suggestion = detectHtmlCaptureMode(code);
      resetRecording();
      setDoc({
        id: nextIdRef.current++,
        name: file.name,
        size: file.size,
        code,
        renderMode: suggestion.renderMode,
      });
      setCaptureKind(suggestion.captureKind);
      setSourceDraft(code);
      setViewMode("preview");
      setReloadKey(0);
      setFileError("");
    } catch (err) {
      setFileError(err instanceof Error ? `读取失败：${err.message}` : "读取文件失败");
    }
  }, [locked, resetRecording]);

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void loadHtmlFile(file);
  };

  const onDragOver = (event: DragEvent) => {
    if (locked) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragging) setDragging(true);
  };

  const onDragLeave = (event: DragEvent) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragging(false);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (locked) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void loadHtmlFile(file);
  };

  const applySourceDraft = () => {
    if (locked) return;
    if (!sourceDraft.trim()) {
      setFileError("请输入 HTML 代码");
      return;
    }
    const suggestion = detectHtmlCaptureMode(sourceDraft);
    const bytes = new Blob([sourceDraft]).size;
    resetRecording();
    setDoc((prev) => ({
      id: nextIdRef.current++,
      name: prev?.name || "",
      size: bytes,
      code: sourceDraft,
      renderMode: suggestion.renderMode,
    }));
    setCaptureKind(suggestion.captureKind);
    setViewMode("preview");
    setReloadKey(0);
    setFileError("");
  };

  const clearDoc = () => {
    if (locked) return;
    resetRecording();
    setDoc(null);
    setSourceDraft("");
    setViewMode("preview");
    setExpanded(false);
    setFileError("");
  };

  const startRecording = () => {
    recording.start(
      frameRef.current
        ? { iframe: frameRef.current, channelId, kind: captureKind }
        : null,
    );
  };

  const aspectPreset = ASPECT_OPTIONS.find((item) => item.id === aspect) ?? ASPECT_OPTIONS[0];
  const framedStyle: CSSProperties | undefined = aspectPreset.w && aspectPreset.h
    ? {
        width: `min(100cqw, calc(100cqh * ${aspectPreset.w} / ${aspectPreset.h}))`,
        height: `min(100cqh, calc(100cqw * ${aspectPreset.h} / ${aspectPreset.w}))`,
      }
    : undefined;

  const sourceDirty = !!doc && sourceDraft !== doc.code;

  // 空状态：拖放导入区
  if (!doc) {
    return (
      <>
        <input
          ref={fileInputRef}
          type="file"
          accept=".html,.htm,text/html"
          onChange={onFileInputChange}
          className="hidden"
        />
        <section
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`group relative flex min-h-[440px] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed px-6 py-16 text-center transition-all ${
            dragging
              ? "border-accent bg-accent/[0.06] ring-2 ring-accent/20"
              : "border-line bg-panel/70 hover:border-accent/55 hover:bg-panel dark:border-white/[0.12] dark:bg-panel/60 dark:hover:border-accent/50"
          }`}
        >
          <div className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-gradient-to-b from-accent/[0.05] to-transparent" />
          <div className="relative mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/15 bg-accent/[0.08] text-accent transition-colors group-hover:border-accent/25 group-hover:bg-accent/[0.12]">
            <Upload size={24} strokeWidth={1.75} />
          </div>
          <h2 className="relative text-base font-semibold tracking-tight text-fg-strong">
            拖入 HTML 文件，或点击选择
          </h2>
          <p className="relative mt-2 text-sm text-fg-muted">
            支持 Three.js、SVG 制作的 3D 场景 · .html / .htm
          </p>
          <button
            type="button"
            className="relative mt-7 inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-accent-fg shadow-sm transition-colors group-hover:bg-accent-hover"
          >
            <FolderOpen size={16} />
            选择文件
          </button>
          {fileError && (
            <p role="alert" className="relative mt-4 text-xs text-rose-600 dark:text-rose-300">
              {fileError}
            </p>
          )}
        </section>
      </>
    );
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".html,.htm,text/html"
        onChange={onFileInputChange}
        className="hidden"
      />

      {expanded && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/65 backdrop-blur-sm dark:bg-black/80"
          onClick={() => { if (!recording.isCapturing) setExpanded(false); }}
        />
      )}

      <section
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={
          expanded
            ? "fixed inset-4 z-50 flex flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-popover dark:border-white/[0.1]"
            : `flex flex-col overflow-hidden rounded-2xl border bg-panel shadow-card transition-colors dark:bg-panel/85 ${
                dragging
                  ? "border-accent ring-2 ring-accent/25"
                  : "border-line dark:border-white/[0.08]"
              }`
        }
      >
        {/* 顶部控制栏 */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line/80 px-4 py-3 dark:border-white/[0.06]">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
            {doc && (
              <div className="inline-flex min-w-0 items-center gap-2 rounded-xl border border-line bg-surface/70 px-3 py-1.5 text-xs dark:border-white/[0.08] dark:bg-ink/60">
                <FileCode2 size={14} className="shrink-0 text-accent" />
                <span className="max-w-44 truncate font-medium text-fg-strong" title={doc.name || recordingLabel}>
                  {doc.name || `${recordingLabel}.html`}
                </span>
                <span className="shrink-0 text-[11px] text-fg-faint">{fmtFileSize(doc.size)}</span>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => fileInputRef.current?.click()}
                  title="更换 HTML 文件"
                  className="ml-1 shrink-0 rounded-md px-2 py-0.5 text-[11px] text-accent-text transition-colors hover:bg-accent/10 disabled:opacity-40"
                >
                  更换
                </button>
              </div>
            )}

            {doc && (
              <div
                role="group"
                aria-label="录制模式"
                className="inline-flex max-w-full flex-wrap items-center gap-y-1 rounded-xl border border-line bg-surface/70 p-1 text-xs dark:border-white/[0.08] dark:bg-ink/60"
              >
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => setCaptureKind("canvas")}
                  title="直接录制 3D / Canvas 画布与 Web Audio 声音，无需浏览器共享弹窗"
                  className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 transition-colors disabled:opacity-40 ${
                    captureKind === "canvas"
                      ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/[0.12]"
                      : "text-fg-muted hover:text-fg-strong"
                  }`}
                >
                  3D 画布
                </button>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => setCaptureKind("html")}
                  title="录制完整 HTML 预览区域（含 DOM 浮层）与标签页声音"
                  className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 transition-colors disabled:opacity-40 ${
                    captureKind === "html"
                      ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/[0.12]"
                      : "text-fg-muted hover:text-fg-strong"
                  }`}
                >
                  整页
                </button>
              </div>
            )}

            {doc && viewMode === "preview" && (
              <RecordingControls
                recording={recording}
                kind={captureKind}
                disabled={!doc}
                onStart={startRecording}
              />
            )}

            {recording.isCapturing && captureKind === "html" && (
              <span role="status" className="text-xs text-fg-muted">整页录制期间请保持预览可见，结束或取消后可切换页面。</span>
            )}

          </div>

          {doc && (
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
              {viewMode === "preview" && (
                <div
                  role="group"
                  aria-label="画幅比例"
                  className="inline-flex max-w-full flex-wrap items-center gap-y-1 rounded-xl border border-line bg-surface/70 p-1 text-xs dark:border-white/[0.08] dark:bg-ink/60"
                >
                  {ASPECT_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      disabled={recording.isCapturing}
                      onClick={() => setAspect(option.id)}
                      className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1 transition-colors disabled:opacity-40 ${
                        aspect === option.id
                          ? "bg-panel font-medium text-fg-strong shadow-sm dark:bg-white/[0.12]"
                          : "text-fg-muted hover:text-fg-strong"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                disabled={recording.isCapturing}
                onClick={() => {
                  setViewMode("preview");
                  setReloadKey((k) => k + 1);
                }}
                title="重新加载页面"
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-line px-3 py-1.5 text-xs text-fg-muted transition-colors hover:border-fg-faint hover:text-fg-strong disabled:opacity-40"
              >
                <RotateCw size={13} />
                重载
              </button>

              <button
                type="button"
                disabled={locked}
                onClick={() => {
                  if (viewMode === "preview") {
                    setSourceDraft(doc.code);
                    setViewMode("source");
                  } else {
                    setViewMode("preview");
                  }
                }}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-line px-3 py-1.5 text-xs text-fg-muted transition-colors hover:border-fg-faint hover:text-fg-strong disabled:opacity-40"
              >
                {viewMode === "preview" ? <Code2 size={13} /> : <Eye size={13} />}
                {viewMode === "preview" ? "源码" : "画面"}
              </button>

              <button
                type="button"
                disabled={recording.isCapturing}
                onClick={() => setExpanded((value) => !value)}
                title={expanded ? "退出全屏" : "放大预览"}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 ${
                  expanded
                    ? "border border-line text-fg-muted hover:border-fg-faint hover:text-fg-strong"
                    : "bg-accent text-accent-fg shadow-sm hover:bg-accent-hover"
                }`}
              >
                {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                {expanded ? "收起" : "放大"}
              </button>

              <button
                type="button"
                disabled={locked}
                onClick={clearDoc}
                title="清空"
                className="inline-flex shrink-0 items-center rounded-xl border border-line p-2 text-fg-muted transition-colors hover:border-rose-400/60 hover:text-rose-600 disabled:opacity-40 dark:hover:text-rose-300"
              >
                <Trash2 size={14} />
              </button>
            </div>
          )}
        </div>

        {fileError && (
          <div
            role="alert"
            className="shrink-0 border-b border-rose-300/70 bg-rose-50 px-4 py-2 text-xs text-rose-700 dark:border-rose-400/20 dark:bg-rose-500/10 dark:text-rose-200"
          >
            {fileError}
          </div>
        )}

        {/* 主画布 / 源码编辑区 */}
        {viewMode === "source" ? (
          <div
            className={`flex flex-col gap-3 p-4 ${
              expanded ? "min-h-0 flex-1" : "h-[min(70vh,680px)]"
            }`}
          >
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setViewMode("preview")}
                className="rounded-xl border border-line px-4 py-1.5 text-xs text-fg-muted hover:text-fg-strong"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!sourceDraft.trim() || !sourceDirty}
                onClick={applySourceDraft}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-40"
              >
                <Eye size={13} />
                预览
              </button>
            </div>
            <textarea
              value={sourceDraft}
              onChange={(event) => setSourceDraft(event.target.value)}
              spellCheck={false}
              placeholder="<!doctype html>&#10;<html>...</html>"
              className="min-h-0 flex-1 resize-none rounded-xl border border-line bg-surface/60 p-3.5 font-mono text-xs leading-6 text-fg-strong outline-none focus:border-accent dark:border-white/[0.08] dark:bg-ink/80"
            />
          </div>
        ) : (
          <div
            className={`relative overflow-hidden ${
              expanded ? "min-h-0 flex-1" : "h-[min(72vh,680px)]"
            } ${aspect === "auto" ? "" : "bg-[#090d14] p-3"}`}
          >
            <div
              style={aspect === "auto" ? undefined : { containerType: "size" }}
              className="flex h-full w-full items-center justify-center"
            >
              <div
                style={framedStyle}
                className={
                  aspect === "auto"
                    ? "relative h-full w-full"
                    : "relative overflow-hidden rounded-lg border border-white/10 shadow-lg"
                }
              >
                <div className="absolute inset-0">
                  <VisualStage
                    key={`${doc.id}-${reloadKey}`}
                    mode={doc.renderMode}
                    code={doc.code}
                    fullHeight
                    paused={!active && !recording.isCapturing}
                    recordingFrame={frameRef}
                    recordingChannelId={channelId}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
