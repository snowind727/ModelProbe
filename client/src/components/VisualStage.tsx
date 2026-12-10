import type { VisualRenderMode } from "@shared/types";
import { toSvgDataUri } from "@shared/visualCode";
import { buildPreviewHistoryBridge } from "@shared/previewHistoryBridge";
import { buildRecordingBridge } from "@shared/recordingBridge";
import { AlertTriangle, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { HTML_PREVIEW_LAYOUT_SHIM } from "../lib/previewLayout";

// 沙盒 iframe（不开启 allow-same-origin）在 opaque origin 下访问 Storage / cookie / history 会抛 SecurityError。
// 注入轻量内存垫片与运行时异常上报，既保持沙盒隔离，也能在模型代码报错时直观展示原因。
function buildSandboxShim(channelId: string): string {
  const id = JSON.stringify(channelId);
  return `<script>(function(){var cid=${id};function rep(msg){try{if(msg&&window.parent)window.parent.postMessage({type:"mp-preview-error",id:cid,message:String(msg).slice(0,400)},"*");}catch(_){}}window.addEventListener("error",function(e){if(e&&e.target&&e.target!==window&&e.target.tagName==="SCRIPT"){rep("脚本加载失败: "+(e.target.src||"unknown"));return;}if(e&&e.message){rep(e.message+(e.lineno?" (L"+e.lineno+")":""));}},true);window.addEventListener("unhandledrejection",function(e){var r=e&&e.reason;rep(r&&r.message?r.message:String(r||"Unhandled Promise Rejection"));});function s(){var m=Object.create(null);return{get length(){return Object.keys(m).length},key:function(i){var k=Object.keys(m);return i>=0&&i<k.length?k[i]:null},getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[String(k)]=String(v)},removeItem:function(k){delete m[String(k)]},clear:function(){m=Object.create(null)}};}["localStorage","sessionStorage"].forEach(function(n){try{var x=window[n];x.setItem("__mp","1");x.removeItem("__mp");}catch(_){try{Object.defineProperty(window,n,{value:s(),configurable:true});}catch(_){}}});try{void document.cookie;}catch(_){var ck="";try{Object.defineProperty(document,"cookie",{get:function(){return ck},set:function(v){ck=String(v)},configurable:true});}catch(_){}};["pushState","replaceState"].forEach(function(fn){try{var o=history[fn];if(typeof o==="function"){history[fn]=function(){try{return o.apply(this,arguments);}catch(_){}};}}catch(_){}});})();</script>`;
}

// 弹窗内的页面脚本可能在布局完成前测得 0×0；加载后等两帧，再让 Canvas / WebGL 按实际尺寸重绘。
const PREVIEW_LAYOUT_SHIM = `<script>addEventListener("load",function(){requestAnimationFrame(function(){requestAnimationFrame(function(){dispatchEvent(new Event("resize"));});});},{once:true});</script>`;

// Let Canvas/WebGL draw, then freeze thumbnail animations instead of running every history scene indefinitely.
const THUMBNAIL_SHIM = `<style>html{overflow:hidden!important}</style><script>(function(){
  var paused=false,raf=window.requestAnimationFrame.bind(window),timeout=window.setTimeout.bind(window),interval=window.setInterval.bind(window),intervals=[];
  window.requestAnimationFrame=function(callback){return raf(function(t){if(!paused)callback(t)});};
  window.setTimeout=function(callback,delay){var args=Array.prototype.slice.call(arguments,2);return timeout(function(){if(!paused&&typeof callback==="function")callback.apply(window,args)},delay);};
  window.setInterval=function(callback,delay){var args=Array.prototype.slice.call(arguments,2);var id=interval(function(){if(!paused&&typeof callback==="function")callback.apply(window,args)},delay);intervals.push(id);return id;};
  function freeze(){paused=true;intervals.forEach(clearInterval);document.getAnimations().forEach(function(a){a.pause()});}
  addEventListener("load",function(){timeout(freeze,2000)},{once:true});timeout(freeze,10000);
})();</script>`;

function injectSandboxShim(html: string, channelId: string, mode: VisualRenderMode, thumbnail: boolean, historyScroll: boolean, historyTouchOnEnd: boolean): string {
  const shim = buildSandboxShim(channelId) + (thumbnail ? "" : buildRecordingBridge(channelId))
    + (mode === "html" ? HTML_PREVIEW_LAYOUT_SHIM : "") + PREVIEW_LAYOUT_SHIM
    + (historyScroll ? buildPreviewHistoryBridge(channelId, historyTouchOnEnd) : "");
  const injected = shim + (thumbnail ? THUMBNAIL_SHIM : "");
  const scriptIdx = html.search(/<script\b/i);
  const headMatch = /<head\b[^>]*>/i.exec(html);
  if (headMatch && (scriptIdx === -1 || headMatch.index < scriptIdx)) {
    const at = headMatch.index + headMatch[0].length;
    return `${html.slice(0, at)}${injected}${html.slice(at)}`;
  }
  const htmlMatch = /<html\b[^>]*>/i.exec(html);
  if (htmlMatch && (scriptIdx === -1 || htmlMatch.index < scriptIdx)) {
    const at = htmlMatch.index + htmlMatch[0].length;
    return `${html.slice(0, at)}${injected}${html.slice(at)}`;
  }
  const doctypeMatch = /<!doctype\b[^>]*>/i.exec(html);
  if (doctypeMatch) {
    const at = doctypeMatch.index + doctypeMatch[0].length;
    return `${html.slice(0, at)}${injected}${html.slice(at)}`;
  }
  return `${injected}${html}`;
}

export function VisualStage({ mode, code, fullHeight, thumbnail = false, recordingFrame, recordingChannelId, onHistoryScroll, historyTouchOnEnd = false }: {
  mode: VisualRenderMode; code: string; fullHeight?: boolean; thumbnail?: boolean;
  recordingFrame?: RefObject<HTMLIFrameElement | null>; recordingChannelId?: string;
  onHistoryScroll?: (delta: number) => void;
  historyTouchOnEnd?: boolean;
}) {
  const ownChannelId = useId();
  const ownFrame = useRef<HTMLIFrameElement>(null);
  const channelId = recordingChannelId ?? ownChannelId;
  const iframeRef = recordingFrame ?? ownFrame;
  const historyScrollRef = useRef(onHistoryScroll);
  historyScrollRef.current = onHistoryScroll;
  const historyScroll = !!onHistoryScroll;
  const [errors, setErrors] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState(false);
  const svgAspectRatio = useMemo(() => {
    const fallback = "16 / 10";
    if (mode !== "svg" || typeof DOMParser === "undefined") return fallback;
    const root = new DOMParser().parseFromString(code, "image/svg+xml").documentElement;
    if (root.localName !== "svg") return fallback;
    const viewBox = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
    if (viewBox?.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0) {
      return `${viewBox[2]} / ${viewBox[3]}`;
    }
    const length = (value: string | null) => value && /^\d*\.?\d+(?:px)?$/i.test(value.trim()) ? parseFloat(value) : 0;
    const width = length(root.getAttribute("width"));
    const height = length(root.getAttribute("height"));
    return width > 0 && height > 0 ? `${width} / ${height}` : fallback;
  }, [mode, code]);

  const srcDoc = useMemo(
    () => (mode === "svg" ? "" : injectSandboxShim(code, channelId, mode, thumbnail, historyScroll, historyTouchOnEnd)),
    [mode, code, channelId, thumbnail, historyScroll, historyTouchOnEnd],
  );

  useEffect(() => {
    setErrors([]);
    setDismissed(false);
  }, [code, mode]);

  useEffect(() => {
    if (mode === "svg" || thumbnail) return;
    function onMessage(event: MessageEvent) {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { type?: string; id?: string; message?: string; delta?: number } | null;
      if (data?.type === "mp-preview-history-scroll" && data.id === channelId && typeof data.delta === "number" && Number.isFinite(data.delta)) {
        historyScrollRef.current?.(data.delta);
        return;
      }
      if (!data || data.type !== "mp-preview-error" || data.id !== channelId || !data.message) return;
      setErrors((prev) => (prev.includes(data.message!) || prev.length >= 5 ? prev : [...prev, data.message!]));
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [mode, channelId, thumbnail]);

  if (mode === "svg") {
    // An image keeps SVG scripts disabled and lets comparison gestures reach the parent.
    if (historyScroll) return <img alt="SVG 画布预览" src={toSvgDataUri(code)}
      className={`block w-full bg-white object-contain ${fullHeight ? "h-full" : ""}`}
      style={fullHeight ? undefined : { aspectRatio: svgAspectRatio }} />;
    const svgDoc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#fff;overflow:hidden}svg{max-width:100%;max-height:100%;width:100%;height:100%;display:block}</style></head><body>${code}</body></html>`;
    return (
      <iframe
        title="SVG 画布预览"
        sandbox=""
        srcDoc={svgDoc}
        className={`block w-full border-0 bg-white ${fullHeight ? "h-full" : ""}`}
        style={fullHeight ? undefined : { aspectRatio: svgAspectRatio }}
      />
    );
  }
  return (
    <div className={`relative w-full ${fullHeight ? "h-full" : "h-[460px]"}`}>
      <iframe
        ref={iframeRef}
        title={mode === "3d" ? "3D 交互预览" : "HTML 实时预览"}
        sandbox={thumbnail ? "allow-scripts" : "allow-scripts allow-forms allow-modals allow-pointer-lock allow-downloads"}
        allow={thumbnail ? "" : "fullscreen; autoplay"}
        tabIndex={thumbnail ? -1 : undefined}
        srcDoc={srcDoc}
        className={`block h-full w-full border-0 ${mode === "3d" ? "bg-[#0b0f17]" : "bg-white"}`}
      />
      {!thumbnail && errors.length > 0 && !dismissed && (
        <div
          title={errors.join("\n")}
          className="absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-lg border border-rose-300/90 bg-rose-50/95 px-3 py-1.5 text-xs text-rose-700 shadow-sm backdrop-blur-md dark:border-rose-400/30 dark:bg-rose-950/90 dark:text-rose-200"
        >
          <AlertTriangle size={13} className="shrink-0 text-rose-500 dark:text-rose-400" />
          <span className="min-w-0 flex-1 truncate font-mono text-[11px]">
            页面运行报错：{errors[0]}
          </span>
          {errors.length > 1 && (
            <span className="shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px]">
              +{errors.length - 1}
            </span>
          )}
          <button
            type="button"
            aria-label="关闭报错提示"
            onClick={() => setDismissed(true)}
            className="shrink-0 rounded p-0.5 text-rose-500 transition-colors hover:bg-rose-500/15 dark:text-rose-300"
          >
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
