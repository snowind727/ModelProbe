// 控制设备像素比、后台/离屏暂停 rAF、以及卸载时立即释放 WebGL 显存上下文，避免多 3D 场景并发拖垮 GPU / WindowServer。
// 录制期间接收 mp-preview-keepalive，由 Worker 定时器驱动 rAF 兜底，保证标签页隐藏或窗口被遮挡时仍持续出帧。
export function buildGpuLifecycleShim(channelId: string, maxPixelRatio?: number): string {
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
  var externalPaused=false,disposed=false,recordingActive=false;
  var nativeRaf=window.requestAnimationFrame.bind(window);
  var nativeCancelRaf=window.cancelAnimationFrame.bind(window);
  var nextRafId=0,pendingRafs=new Map(),activeRafs=new Map();
  var pumpTimer=null,pumpWorker=null,pumpUrl="";
  var FALLBACK_TICK=33,FALLBACK_DELAY=20,STALL_DELAY=80;
  var lastNativeAt=0;
  function nowMs(){
    try{if(window.performance&&typeof window.performance.now==="function")return window.performance.now();}catch(_){}
    return Date.now();
  }
  function isPaused(){return disposed||externalPaused||(document.hidden&&!recordingActive);}
  function fire(cb,t){
    if(disposed)return;
    try{cb(t);}catch(error){setTimeout(function(){throw error;},0);}
  }
  function pump(){
    if(disposed||!activeRafs.size)return;
    var now=nowMs();
    if(!document.hidden&&lastNativeAt>0&&now-lastNativeAt<STALL_DELAY)return;
    activeRafs.forEach(function(entry,id){
      if(activeRafs.get(id)!==entry)return;
      if(now-entry.startedAt<FALLBACK_DELAY)return;
      activeRafs.delete(id);
      if(entry.handle!==undefined){try{nativeCancelRaf(entry.handle);}catch(_){}}
      if(isPaused()){pendingRafs.set(id,entry.cb);return;}
      fire(entry.cb,now);
    });
  }
  function startPump(){
    if(disposed||!recordingActive||pumpTimer!==null||pumpWorker)return;
    try{
      if(typeof Worker==="function"&&typeof Blob==="function"&&typeof URL!=="undefined"&&typeof URL.createObjectURL==="function"){
        pumpUrl=URL.createObjectURL(new Blob(["setInterval(function(){postMessage(0);},"+FALLBACK_TICK+");"],{type:"text/javascript"}));
        pumpWorker=new Worker(pumpUrl);
        pumpWorker.onmessage=pump;
        return;
      }
    }catch(_){
      pumpWorker=null;
      if(pumpUrl){try{URL.revokeObjectURL(pumpUrl);}catch(_){}pumpUrl="";}
    }
    pumpTimer=setInterval(pump,FALLBACK_TICK);
  }
  function stopPump(){
    if(pumpTimer!==null){clearInterval(pumpTimer);pumpTimer=null;}
    if(pumpWorker){try{pumpWorker.terminate();}catch(_){}pumpWorker=null;}
    if(pumpUrl){try{URL.revokeObjectURL(pumpUrl);}catch(_){}pumpUrl="";}
  }
  function schedule(id,cb){
    var entry={cb:cb,handle:undefined,startedAt:nowMs()};
    activeRafs.set(id,entry);
    try{
      entry.handle=nativeRaf(function(t){
        if(activeRafs.get(id)!==entry)return;
        activeRafs.delete(id);
        if(disposed)return;
        lastNativeAt=nowMs();
        if(isPaused()){pendingRafs.set(id,cb);return;}
        cb(typeof t==="number"?t:nowMs());
      });
    }catch(_){activeRafs.delete(id);pendingRafs.set(id,cb);}
  }
  window.requestAnimationFrame=function(cb){
    if(typeof cb!=="function")return 0;
    var id=++nextRafId;
    if(disposed)return id;
    if(isPaused()){pendingRafs.set(id,cb);return id;}
    schedule(id,cb);
    if(recordingActive)startPump();
    return id;
  };
  window.cancelAnimationFrame=function(id){
    pendingRafs.delete(id);
    var entry=activeRafs.get(id);
    if(!entry)return;
    activeRafs.delete(id);
    if(entry.handle!==undefined){try{nativeCancelRaf(entry.handle);}catch(_){}}
  };
  function syncPause(){
    if(disposed||isPaused())return;
    if(pendingRafs.size){
      var queued=Array.from(pendingRafs.entries());
      pendingRafs.clear();
      for(var i=0;i<queued.length;i++){schedule(queued[i][0],queued[i][1]);}
    }
    if(recordingActive)startPump();
  }
  document.addEventListener("visibilitychange",syncPause);
  window.addEventListener("mp-preview-keepalive",function(event){
    var active=!!(event&&event.detail&&event.detail.active);
    if(active===recordingActive)return;
    recordingActive=active;
    if(recordingActive)startPump();else stopPump();
    syncPause();
  });
  window.addEventListener("message",function(event){
    if(event.source!==window.parent)return;
    var data=event.data;
    if(!data||data.id!==cid)return;
    if(data.type==="mp-preview-pause"){
      externalPaused=!!data.paused;
      if(externalPaused){
        activeRafs.forEach(function(entry,id){
          if(entry.handle!==undefined){try{nativeCancelRaf(entry.handle);}catch(_){}}
          pendingRafs.set(id,entry.cb);
        });
        activeRafs.clear();
      }
      syncPause();
    }else if(data.type==="mp-preview-dispose"){
      disposed=true;
      pendingRafs.clear();
      activeRafs.forEach(function(entry){
        if(entry.handle!==undefined){try{nativeCancelRaf(entry.handle);}catch(_){}}
      });
      activeRafs.clear();
      stopPump();
      loseWebGL();
    }
  });
  window.addEventListener("pagehide",function(){
    disposed=true;
    pendingRafs.clear();
    activeRafs.forEach(function(entry){
      if(entry.handle!==undefined){try{nativeCancelRaf(entry.handle);}catch(_){}}
    });
    activeRafs.clear();
    stopPump();
    loseWebGL();
  });
})();</script>`;
}
