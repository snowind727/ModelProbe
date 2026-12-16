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

// 控制设备像素比、后台/离屏暂停 rAF、以及卸载时立即释放 WebGL 显存上下文，避免多 3D 场景并发拖垮 GPU / WindowServer。
function buildGpuLifecycleShim(channelId: string, maxPixelRatio?: number): string {
  const id = JSON.stringify(channelId).replace(/</g, "\\u003c");
  const maxDpr = maxPixelRatio && maxPixelRatio > 0 ? maxPixelRatio : 0;
  return `<script>(function(){
  var cid=${id},maxDpr=${maxDpr};
  if(maxDpr>0){
    var capped=Math.min(Number(window.devicePixelRatio)||1,maxDpr);
    try{Object.defineProperty(window,"devicePixelRatio",{get:function(){return capped;},configurable:true});}catch(_){}
  }
  var glContexts=[];
  var canvasProto=window.HTMLCanvasElement&&window.HTMLCanvasElement.prototype;
  var nativeGetContext=canvasProto&&canvasProto.getContext;
  if(nativeGetContext){
    canvasProto.getContext=function(type){
      var ctx=nativeGetContext.apply(this,arguments);
      if(ctx&&(type==="webgl"||type==="webgl2"||type==="experimental-webgl")&&glContexts.indexOf(ctx)===-1){
        glContexts.push(ctx);
      }
      return ctx;
    };
  }
  function loseWebGL(){
    while(glContexts.length){
      var ctx=glContexts.pop();
      try{var ext=ctx&&ctx.getExtension&&ctx.getExtension("WEBGL_lose_context");if(ext)ext.loseContext();}catch(_){}
    }
  }
  var externalPaused=false,disposed=false;
  var nativeRaf=window.requestAnimationFrame.bind(window);
  var nativeCancelRaf=window.cancelAnimationFrame.bind(window);
  var nextRafId=0,pendingRafs=new Map(),nativeRafIds=new Map();
  function isPaused(){return disposed||externalPaused||document.hidden;}
  function scheduleNative(id,cb){
    var handle=nativeRaf(function(t){
      nativeRafIds.delete(id);
      if(disposed)return;
      if(isPaused()){pendingRafs.set(id,cb);return;}
      cb(t);
    });
    nativeRafIds.set(id,handle);
  }
  window.requestAnimationFrame=function(cb){
    if(typeof cb!=="function")return 0;
    var id=++nextRafId;
    if(disposed)return id;
    if(isPaused()){pendingRafs.set(id,cb);return id;}
    scheduleNative(id,cb);
    return id;
  };
  window.cancelAnimationFrame=function(id){
    pendingRafs.delete(id);
    var handle=nativeRafIds.get(id);
    if(handle!==undefined){nativeRafIds.delete(id);nativeCancelRaf(handle);}
  };
  function syncPause(){
    if(disposed||isPaused())return;
    if(!pendingRafs.size)return;
    var queued=Array.from(pendingRafs.entries());
    pendingRafs.clear();
    for(var i=0;i<queued.length;i++){scheduleNative(queued[i][0],queued[i][1]);}
  }
  document.addEventListener("visibilitychange",syncPause);
  window.addEventListener("message",function(event){
    if(event.source!==window.parent)return;
    var data=event.data;
    if(!data||data.id!==cid)return;
    if(data.type==="mp-preview-pause"){
      externalPaused=!!data.paused;
      syncPause();
    }else if(data.type==="mp-preview-dispose"){
      disposed=true;
      pendingRafs.clear();
      nativeRafIds.forEach(function(h){nativeCancelRaf(h);});
      nativeRafIds.clear();
      loseWebGL();
    }
  });
  window.addEventListener("pagehide",function(){disposed=true;loseWebGL();});
})();</script>`;
}

// Let Canvas/WebGL draw, capture a static snapshot for 3D thumbnails so the parent can release the WebGL context, then freeze.
function buildThumbnailShim(channelId: string, mode: VisualRenderMode, maxPixelRatio?: number): string {
  const id = JSON.stringify(channelId).replace(/</g, "\\u003c");
  const capture3d = mode === "3d";
  const maxDpr = maxPixelRatio && maxPixelRatio > 0 ? maxPixelRatio : 1;
  return `<style>html{overflow:hidden!important}</style><script>(function(){
  var cid=${id},capture3d=${capture3d ? "true" : "false"},maxDpr=${maxDpr};
  if(maxDpr>0){
    var capped=Math.min(Number(window.devicePixelRatio)||1,maxDpr);
    try{Object.defineProperty(window,"devicePixelRatio",{get:function(){return capped;},configurable:true});}catch(_){}
  }
  var glContexts=[];
  var canvasProto=window.HTMLCanvasElement&&window.HTMLCanvasElement.prototype;
  var nativeGetContext=canvasProto&&canvasProto.getContext;
  if(nativeGetContext){
    canvasProto.getContext=function(type){
      var ctx=nativeGetContext.apply(this,arguments);
      if(ctx&&(type==="webgl"||type==="webgl2"||type==="experimental-webgl")&&glContexts.indexOf(ctx)===-1){
        glContexts.push(ctx);
      }
      return ctx;
    };
  }
  function loseWebGL(){
    while(glContexts.length){
      var ctx=glContexts.pop();
      try{var ext=ctx&&ctx.getExtension&&ctx.getExtension("WEBGL_lose_context");if(ext)ext.loseContext();}catch(_){}
    }
  }
  var paused=false,readyToCapture=false,snapshotSent=false,renderedFrames=0;
  var raf=window.requestAnimationFrame.bind(window),timeout=window.setTimeout.bind(window),interval=window.setInterval.bind(window),intervals=[];
  function findCanvas(){
    var list=Array.from(document.querySelectorAll("canvas")).filter(function(c){return c.width>=2&&c.height>=2;});
    list.sort(function(a,b){return b.width*b.height-a.width*a.height;});
    return list[0]||null;
  }
  function trySnapshot(){
    if(snapshotSent||!capture3d||!glContexts.length)return false;
    var canvas=findCanvas();
    if(!canvas)return false;
    try{
      var url=canvas.toDataURL("image/webp",0.85);
      if(!url||url.length<128||url.indexOf("data:image/")!==0)url=canvas.toDataURL("image/png");
      if(url&&url.length>=128&&url.indexOf("data:image/")===0){
        snapshotSent=true;
        if(window.parent)window.parent.postMessage({type:"mp-thumbnail-snapshot",id:cid,dataUrl:url},"*");
        return true;
      }
    }catch(_){}
    return false;
  }
  function freeze(releaseGl){
    paused=true;
    intervals.forEach(clearInterval);
    try{document.getAnimations().forEach(function(a){a.pause();});}catch(_){}
    if(releaseGl)loseWebGL();
  }
  window.requestAnimationFrame=function(callback){
    return raf(function(t){
      if(paused)return;
      callback(t);
      renderedFrames++;
      if(capture3d&&readyToCapture&&renderedFrames>=3&&!snapshotSent){
        if(trySnapshot())freeze(true);
      }
    });
  };
  window.setTimeout=function(callback,delay){var args=Array.prototype.slice.call(arguments,2);return timeout(function(){if(!paused&&typeof callback==="function")callback.apply(window,args)},delay);};
  window.setInterval=function(callback,delay){var args=Array.prototype.slice.call(arguments,2);var id=interval(function(){if(!paused&&typeof callback==="function")callback.apply(window,args)},delay);intervals.push(id);return id;};
  addEventListener("load",function(){
    if(capture3d)timeout(function(){readyToCapture=true;},900);
    timeout(function(){var ok=trySnapshot();freeze(ok);},2400);
  },{once:true});
  if(capture3d)timeout(function(){readyToCapture=true;},4000);
  timeout(function(){var ok=trySnapshot();freeze(ok);},10000);
  window.addEventListener("message",function(event){
    if(event.source===window.parent&&event.data&&event.data.id===cid&&event.data.type==="mp-preview-dispose"){
      freeze(true);
    }
  });
  window.addEventListener("pagehide",function(){freeze(true);});
})();</script>`;
}

function injectSandboxShim(html: string, channelId: string, mode: VisualRenderMode, thumbnail: boolean, historyScroll: boolean, historyTouchOnEnd: boolean, maxPixelRatio?: number): string {
  const shim = buildSandboxShim(channelId)
    + (thumbnail ? buildThumbnailShim(channelId, mode, maxPixelRatio) : buildGpuLifecycleShim(channelId, maxPixelRatio) + buildRecordingBridge(channelId, mode === "3d" ? "#0b0f17" : "#ffffff"))
    + (mode === "html" ? HTML_PREVIEW_LAYOUT_SHIM : "") + PREVIEW_LAYOUT_SHIM
    + (historyScroll ? buildPreviewHistoryBridge(channelId, historyTouchOnEnd) : "");
  const injected = shim;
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

export function VisualStage({ mode, code, fullHeight, thumbnail = false, paused = false, maxPixelRatio, recordingFrame, recordingChannelId, onHistoryScroll, historyTouchOnEnd = false, onRuntimeError, onSnapshot }: {
  mode: VisualRenderMode; code: string; fullHeight?: boolean; thumbnail?: boolean;
  paused?: boolean; maxPixelRatio?: number;
  recordingFrame?: RefObject<HTMLIFrameElement | null>; recordingChannelId?: string;
  onHistoryScroll?: (delta: number) => void;
  historyTouchOnEnd?: boolean;
  onRuntimeError?: (message: string) => void;
  onSnapshot?: (dataUrl: string) => void;
}) {
  const ownChannelId = useId();
  const ownFrame = useRef<HTMLIFrameElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const channelId = recordingChannelId ?? ownChannelId;
  const iframeRef = recordingFrame ?? ownFrame;
  const historyScrollRef = useRef(onHistoryScroll);
  historyScrollRef.current = onHistoryScroll;
  const runtimeErrorRef = useRef(onRuntimeError);
  runtimeErrorRef.current = onRuntimeError;
  const snapshotRef = useRef(onSnapshot);
  snapshotRef.current = onSnapshot;
  const historyScroll = !!onHistoryScroll;
  const [inView, setInView] = useState(true);
  const [errors, setErrors] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState(false);
  const effectivePaused = !thumbnail && (paused || (!recordingFrame && !inView));
  const effectivePausedRef = useRef(effectivePaused);
  effectivePausedRef.current = effectivePaused;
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
    () => (mode === "svg" ? "" : injectSandboxShim(code, channelId, mode, thumbnail, historyScroll, historyTouchOnEnd, maxPixelRatio)),
    [mode, code, channelId, thumbnail, historyScroll, historyTouchOnEnd, maxPixelRatio],
  );

  useEffect(() => {
    setErrors([]);
    setDismissed(false);
  }, [code, mode]);

  useEffect(() => {
    if (mode === "svg" || thumbnail || recordingFrame || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const el = wrapperRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => setInView(entry.isIntersecting),
      { rootMargin: "120px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [mode, thumbnail, recordingFrame]);

  useEffect(() => {
    if (mode === "svg" || thumbnail) return;
    try {
      iframeRef.current?.contentWindow?.postMessage({ type: "mp-preview-pause", id: channelId, paused: effectivePaused }, "*");
    } catch {
      // ignore cross-origin/detached frame errors
    }
  }, [mode, thumbnail, channelId, effectivePaused, iframeRef]);

  useEffect(() => {
    if (mode === "svg") return;
    const frame = iframeRef;
    return () => {
      try {
        frame.current?.contentWindow?.postMessage({ type: "mp-preview-dispose", id: channelId }, "*");
      } catch {
        // ignore detached frame errors
      }
    };
  }, [mode, channelId, srcDoc, iframeRef]);

  useEffect(() => {
    if (mode === "svg") return;
    if (thumbnail && !onSnapshot) return;
    function onMessage(event: MessageEvent) {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { type?: string; id?: string; message?: string; delta?: number; dataUrl?: string } | null;
      if (thumbnail) {
        if (data?.type === "mp-thumbnail-snapshot" && data.id === channelId && typeof data.dataUrl === "string" && data.dataUrl.startsWith("data:image/")) {
          snapshotRef.current?.(data.dataUrl);
        }
        return;
      }
      if (data?.type === "mp-preview-history-scroll" && data.id === channelId && typeof data.delta === "number" && Number.isFinite(data.delta)) {
        historyScrollRef.current?.(data.delta);
        return;
      }
      if (!data || data.type !== "mp-preview-error" || data.id !== channelId || typeof data.message !== "string" || !data.message) return;
      const message = data.message.slice(0, 400);
      setErrors((prev) => (prev.includes(message) || prev.length >= 5 ? prev : [...prev, message]));
      runtimeErrorRef.current?.(message);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [mode, channelId, thumbnail, onSnapshot, iframeRef]);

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
    <div ref={wrapperRef} className={`relative w-full ${fullHeight ? "h-full" : "h-[460px]"}`}>
      <iframe
        ref={iframeRef}
        title={mode === "3d" ? "3D 交互预览" : "HTML 实时预览"}
        sandbox={thumbnail ? "allow-scripts" : "allow-scripts allow-forms allow-modals allow-pointer-lock allow-downloads"}
        allow={thumbnail ? "" : "fullscreen; autoplay"}
        tabIndex={thumbnail ? -1 : undefined}
        srcDoc={srcDoc}
        onLoad={() => {
          if (thumbnail) return;
          try {
            iframeRef.current?.contentWindow?.postMessage({ type: "mp-preview-pause", id: channelId, paused: effectivePausedRef.current }, "*");
          } catch {
            // ignore
          }
        }}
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
