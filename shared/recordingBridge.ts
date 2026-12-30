export type RecordingQuality = "2k" | "4k";

/** 在不开放 allow-same-origin 的前提下录制沙盒内的 Canvas。 */
export function buildRecordingBridge(channelId: string, fallbackBackground = "#0b0f17"): string {
  const id = JSON.stringify(channelId).replace(/</g, "\\u003c");
  const fallbackBg = JSON.stringify(fallbackBackground).replace(/</g, "\\u003c");
  return `<script>(function () {
  var cid = ${id};
  var fallbackBg = ${fallbackBg};
  var active = null;
  var contexts = [];
  var canvasProto = window.HTMLCanvasElement && window.HTMLCanvasElement.prototype;
  var nativeGetContext = canvasProto && canvasProto.getContext;
  if (nativeGetContext) {
    canvasProto.getContext = function (type, attrs) {
      var isWebGL = type === "webgl" || type === "webgl2" || type === "experimental-webgl";
      if (isWebGL) {
        var nextAttrs = attrs && typeof attrs === "object"
          ? Object.assign({}, attrs, { preserveDrawingBuffer: true })
          : { preserveDrawingBuffer: true };
        return nativeGetContext.call(this, type, nextAttrs);
      }
      return nativeGetContext.apply(this, arguments);
    };
  }
  var NativeAudioContext = window.AudioContext || window.webkitAudioContext;
  var audioPrototype = window.AudioNode && window.AudioNode.prototype;
  var nativeConnect = audioPrototype && audioPrototype.connect;
  var nativeDisconnect = audioPrototype && audioPrototype.disconnect;
  function warnAudio() {
    if (active) post("mp-recording-audio-warning", active.session, { message: "当前页面的音频无法完整捕获，请确认视频声音后再保存" });
  }
  function attachAudio(mix, state) {
    if (!mix || mix.sources.has(state) || state.context.state === "closed") return;
    var source = mix.context.createMediaStreamSource(state.bus.stream);
    source.connect(mix.destination);
    mix.sources.set(state, source);
  }
  function audioState(context) {
    if (!context || typeof context.createMediaStreamDestination !== "function" || context.state === "closed") return null;
    var state = contexts.find(function (item) { return item.context === context; });
    if (state) return state;
    state = { context: context, bus: context.createMediaStreamDestination(), connections: new WeakMap() };
    contexts.push(state);
    if (active && active.audio) attachAudio(active.audio, state);
    context.addEventListener("statechange", function () {
      if (context.state !== "closed") return;
      contexts = contexts.filter(function (item) { return item !== state; });
      state.bus.stream.getTracks().forEach(function (track) { track.stop(); });
      if (active && active.audio && active.audio.sources.has(state)) {
        active.audio.sources.get(state).disconnect();
        active.audio.sources.delete(state);
      }
    });
    return state;
  }
  // 旁路复制最终送往扬声器的信号，保留页面原有播放、增益和静音行为。
  if (nativeConnect && nativeDisconnect) {
    audioPrototype.connect = function (destination, output) {
      var result = nativeConnect.apply(this, arguments);
      try {
        if (this.context && destination === this.context.destination) {
          var state = audioState(this.context);
          var port = output || 0;
          if (state) {
            var ports = state.connections.get(this);
            if (!ports || !ports.has(port)) {
              nativeConnect.call(this, state.bus, port, 0);
              if (!ports) {
                ports = new Set();
                state.connections.set(this, ports);
              }
              ports.add(port);
            }
          }
        }
      } catch (_) { warnAudio(); }
      return result;
    };
    audioPrototype.disconnect = function (destination, output) {
      var result = nativeDisconnect.apply(this, arguments);
      try {
        var state = contexts.find(function (item) { return item.context === this.context; }, this);
        var ports = state && state.connections.get(this);
        if (ports) {
          if (arguments.length === 0) {
            state.connections.delete(this);
          } else if (typeof destination === "number") {
            ports.delete(destination);
            if (!ports.size) state.connections.delete(this);
          } else if (destination === this.context.destination) {
            if (typeof output === "number") {
              if (ports.has(output)) {
                try { nativeDisconnect.call(this, state.bus, output, 0); } catch (_) {}
                ports.delete(output);
                if (!ports.size) state.connections.delete(this);
              }
            } else {
              ports.forEach(function (port) {
                try { nativeDisconnect.call(this, state.bus, port, 0); } catch (_) {}
              }, this);
              state.connections.delete(this);
            }
          }
        }
      } catch (_) { warnAudio(); }
      return result;
    };
  }
  function releaseAudio(mix) {
    if (!mix) return;
    if (mix.keepalive) {
      try { mix.keepalive.stop(); } catch (_) {}
      try { mix.keepalive.disconnect(); } catch (_) {}
      mix.keepalive = null;
    }
    mix.sources.forEach(function (source) { source.disconnect(); });
    mix.sources.clear();
    mix.context.close().catch(function () {});
  }
  function recordingAudio(stream) {
    if (!NativeAudioContext || !nativeConnect || !nativeDisconnect) return null;
    var context = new NativeAudioContext();
    var mix = { context: context, destination: context.createMediaStreamDestination(), sources: new Map(), keepalive: null };
    try {
      // 无声音播放时也向 MediaStreamAudioDestinationNode 注入 0 振幅静音帧，避免浏览器 MediaRecorder 等待首帧音频导致编码器初始化超时。
      if (typeof context.createConstantSource === "function") {
        var silent = context.createConstantSource();
        if (silent.offset) silent.offset.value = 0;
        nativeConnect.call(silent, mix.destination);
        silent.start();
        mix.keepalive = silent;
      } else if (typeof context.createOscillator === "function" && typeof context.createGain === "function") {
        var osc = context.createOscillator();
        var gain = context.createGain();
        if (gain.gain) gain.gain.value = 0;
        nativeConnect.call(osc, gain);
        nativeConnect.call(gain, mix.destination);
        osc.start();
        mix.keepalive = osc;
      }
      contexts.forEach(function (state) { attachAudio(mix, state); });
      mix.destination.stream.getAudioTracks().forEach(function (track) { stream.addTrack(track); });
      context.resume().catch(function () { warnAudio(); });
      return mix;
    } catch (error) { releaseAudio(mix); throw error; }
  }
  function resumeRecordingAudio() {
    if (active && active.audio && active.audio.context.state === "suspended") active.audio.context.resume().catch(function () { warnAudio(); });
  }
  window.addEventListener("pointerdown", resumeRecordingAudio, true);
  window.addEventListener("keydown", resumeRecordingAudio, true);
  function post(type, session, extra, transfer) {
    var message = Object.assign({ type: type, id: cid, session: session }, extra || {});
    window.parent.postMessage(message, "*", transfer || []);
  }
  function setRecordingActive(active) {
    try {
      if (typeof window.dispatchEvent !== "function" || typeof CustomEvent !== "function") return;
      window.dispatchEvent(new CustomEvent("mp-preview-keepalive", { detail: { active: !!active } }));
    } catch (_) {}
  }
  function release(record) {
    if (record.released) return;
    record.released = true;
    setRecordingActive(false);
    clearTimeout(record.encoderTimer);
    record.cleanups.forEach(function (cleanup) { cleanup(); });
    record.cleanups = [];
    if (record.stream) record.stream.getTracks().forEach(function (track) { track.stop(); });
    releaseAudio(record.audio);
    record.audio = null;
    if (active === record) active = null;
  }
  function cancel(record) {
    record.discard = true;
    if (record.recorder && record.recorder.state !== "inactive") record.recorder.stop();
    release(record);
  }
  function findCanvas() {
    return Array.from(document.querySelectorAll("canvas")).filter(function (canvas) {
      if (typeof canvas.hasAttribute === "function" && canvas.hasAttribute("data-mp-recording-compositor")) return false;
      var box = canvas.getBoundingClientRect();
      return canvas.width >= 2 && canvas.height >= 2 && box.width > 1 && box.height > 1;
    }).sort(function (a, b) {
      var x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      return y.width * y.height - x.width * x.height;
    })[0];
  }
  function waitForCanvas(record) {
    return new Promise(function (resolve, reject) {
      var deadline = Date.now() + 20000, timer;
      function cleanup() { clearTimeout(timer); reject(new Error("录制已取消")); }
      record.cleanups.push(cleanup);
      function check() {
        if (record.discard) return cleanup();
        var canvas = findCanvas();
        if (canvas) { resolve(canvas); return; }
        if (Date.now() >= deadline) { reject(new Error("未找到可录制的画布，请等待 3D 场景加载后重试")); return; }
        timer = setTimeout(check, 50);
      }
      check();
    });
  }
  function waitForAudio(record) {
    if (!record.audio || record.audio.context.state === "running") return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var context = record.audio.context, button, timer, finished = false;
      function cleanup() {
        clearTimeout(timer);
        context.removeEventListener("statechange", check);
        if (button) button.remove();
      }
      function check() {
        if (finished) return;
        if (context.state === "running") { finished = true; cleanup(); resolve(); }
        else if (context.state === "closed") { finished = true; cleanup(); reject(new Error("音频初始化失败，请重新打开预览后录制")); }
      }
      record.cleanups.push(function () { cleanup(); if (!finished) { finished = true; reject(new Error("录制已取消")); } });
      context.addEventListener("statechange", check);
      function resume() { context.resume().then(check).catch(function () {}); }
      resume();
      timer = setTimeout(function () {
        if (finished) return;
        button = document.createElement("button");
        button.textContent = "点击画面开始有声录制";
        button.style.cssText = "position:fixed;inset:0;z-index:2147483647;width:100%;height:100%;border:0;background:rgba(8,15,25,.55);color:white;font:600 18px system-ui;cursor:pointer;backdrop-filter:blur(2px)";
        button.onclick = function (event) { event.stopPropagation(); resume(); };
        document.body.appendChild(button);
        post("mp-recording-awaiting-gesture", record.session, { message: "首次有声录制需要点击画面，以启用浏览器音频" });
      }, 150);
      check();
    });
  }
  function splitCssList(input) {
    var parts = [], depth = 0, start = 0;
    for (var i = 0; i < input.length; i++) {
      var ch = input[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === "," && depth === 0) {
        parts.push(input.slice(start, i).trim());
        start = i + 1;
      }
    }
    var tail = input.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
  }
  function parseGradientStops(items) {
    var stops = items.map(function (raw) {
      var text = raw.trim();
      var match = /\\s+(-?\\d*\\.?\\d+)(%|px)?$/i.exec(text);
      var color = text, pos = null;
      if (match && text.slice(0, match.index).trim()) {
        color = text.slice(0, match.index).trim();
        var num = parseFloat(match[1]);
        if (Number.isFinite(num) && (!match[2] || match[2] === "%")) {
          pos = Math.max(0, Math.min(1, num / 100));
        }
      }
      return { color: color, pos: pos };
    }).filter(function (stop) { return !!stop.color; });
    if (stops.length < 2) return null;
    if (stops[0].pos === null) stops[0].pos = 0;
    if (stops[stops.length - 1].pos === null) stops[stops.length - 1].pos = 1;
    var lastDefined = 0;
    for (var i = 1; i < stops.length; i++) {
      if (stops[i].pos === null) continue;
      var gap = i - lastDefined;
      if (gap > 1) {
        var from = stops[lastDefined].pos, to = stops[i].pos;
        for (var j = 1; j < gap; j++) stops[lastDefined + j].pos = from + (to - from) * (j / gap);
      }
      lastDefined = i;
    }
    return stops;
  }
  function parseCssCoord(token, size) {
    if (!token || token === "center") return size * 0.5;
    if (token === "left" || token === "top") return 0;
    if (token === "right" || token === "bottom") return size;
    if (token.endsWith("%")) {
      var pct = parseFloat(token);
      return Number.isFinite(pct) ? size * pct / 100 : size * 0.5;
    }
    var px = parseFloat(token);
    return Number.isFinite(px) ? px : size * 0.5;
  }
  function isColorStart(text) {
    return /^(?:#|rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color\\()/i.test(text);
  }
  function paintLinearGradient(ctx, body, w, h) {
    var parts = splitCssList(body);
    if (parts.length < 2) return;
    var first = parts[0], angle = 180, stopStart = 0;
    if (!isColorStart(first)) {
      var angleMatch = /^(-?\\d*\\.?\\d+)(deg|rad|grad|turn)$/i.exec(first);
      if (angleMatch) {
        var val = parseFloat(angleMatch[1]), unit = angleMatch[2].toLowerCase();
        angle = unit === "deg" ? val : unit === "turn" ? val * 360 : unit === "grad" ? val * 0.9 : val * 180 / Math.PI;
        stopStart = 1;
      } else if (/^to\\s+/i.test(first)) {
        var dirs = first.toLowerCase().slice(3).trim().split(/\\s+/);
        var dx = (dirs.indexOf("right") !== -1 ? 1 : 0) - (dirs.indexOf("left") !== -1 ? 1 : 0);
        var dy = (dirs.indexOf("bottom") !== -1 ? 1 : 0) - (dirs.indexOf("top") !== -1 ? 1 : 0);
        if (dx || dy) {
          angle = Math.atan2(dx * h, -dy * w) * 180 / Math.PI;
          stopStart = 1;
        }
      }
    }
    var stops = parseGradientStops(parts.slice(stopStart));
    if (!stops) return;
    var rad = angle * Math.PI / 180;
    var vx = Math.sin(rad), vy = -Math.cos(rad);
    var half = (Math.abs(w * vx) + Math.abs(h * vy)) / 2;
    var grad = ctx.createLinearGradient(w / 2 - vx * half, h / 2 - vy * half, w / 2 + vx * half, h / 2 + vy * half);
    for (var i = 0; i < stops.length; i++) grad.addColorStop(stops[i].pos, stops[i].color);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }
  function paintRadialGradient(ctx, body, w, h) {
    var parts = splitCssList(body);
    if (parts.length < 2) return;
    var first = parts[0], stopStart = 0, cx = w * 0.5, cy = h * 0.5, isCircle = false, sizeMode = "farthest-corner";
    if (!isColorStart(first) && /\\b(?:circle|ellipse|at|closest-side|farthest-side|closest-corner|farthest-corner)\\b/i.test(first)) {
      stopStart = 1;
      isCircle = /\\bcircle\\b/i.test(first);
      var sizeMatch = /\\b(closest-side|farthest-side|closest-corner|farthest-corner)\\b/i.exec(first);
      if (sizeMatch) sizeMode = sizeMatch[1].toLowerCase();
      var atMatch = /\\bat\\s+(.+)$/i.exec(first);
      if (atMatch) {
        var posTokens = atMatch[1].trim().split(/\\s+/);
        cx = parseCssCoord(posTokens[0], w);
        cy = parseCssCoord(posTokens[1] || "center", h);
      }
    }
    var stops = parseGradientStops(parts.slice(stopStart));
    if (!stops) return;
    var dxNear = Math.min(cx, w - cx), dxFar = Math.max(cx, w - cx);
    var dyNear = Math.min(cy, h - cy), dyFar = Math.max(cy, h - cy);
    var rx = sizeMode === "closest-side" ? dxNear : sizeMode === "farthest-side" ? dxFar
      : sizeMode === "closest-corner" ? Math.hypot(dxNear, dyNear) : Math.hypot(dxFar, dyFar);
    var ry = sizeMode === "closest-side" ? dyNear : sizeMode === "farthest-side" ? dyFar
      : sizeMode === "closest-corner" ? Math.hypot(dxNear, dyNear) : Math.hypot(dxFar, dyFar);
    if (isCircle) {
      var r = sizeMode === "closest-side" ? Math.min(dxNear, dyNear) : sizeMode === "farthest-side" ? Math.max(dxFar, dyFar)
        : sizeMode === "closest-corner" ? Math.hypot(dxNear, dyNear) : Math.hypot(dxFar, dyFar);
      var grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, r));
      for (var i = 0; i < stops.length; i++) grad.addColorStop(stops[i].pos, stops[i].color);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    } else {
      var sx = Math.max(1, sizeMode === "closest-corner" ? dxNear * Math.SQRT2 : sizeMode === "farthest-corner" ? dxFar * Math.SQRT2 : rx);
      var sy = Math.max(1, sizeMode === "closest-corner" ? dyNear * Math.SQRT2 : sizeMode === "farthest-corner" ? dyFar * Math.SQRT2 : ry);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, sy / sx);
      var eGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, sx);
      for (var j = 0; j < stops.length; j++) eGrad.addColorStop(stops[j].pos, stops[j].color);
      ctx.fillStyle = eGrad;
      ctx.fillRect(-cx, -cy * (sx / sy), w, h * (sx / sy));
      ctx.restore();
    }
  }
  function paintResolvedBackground(ctx, sourceCanvas, w, h) {
    ctx.fillStyle = fallbackBg;
    ctx.fillRect(0, 0, w, h);
    if (typeof window.getComputedStyle !== "function") return;
    try {
      var chain = [];
      var node = sourceCanvas;
      while (node) {
        chain.push(node);
        node = node.parentElement || null;
      }
      if (document.body && chain.indexOf(document.body) === -1) chain.push(document.body);
      if (document.documentElement && chain.indexOf(document.documentElement) === -1) chain.push(document.documentElement);
      for (var i = chain.length - 1; i >= 0; i--) {
        var style = window.getComputedStyle(chain[i]);
        if (!style) continue;
        var bgColor = style.backgroundColor;
        if (bgColor && bgColor !== "transparent" && !/^rgba\\(\\s*0\\s*,\\s*0\\s*,\\s*0\\s*,\\s*0(?:\\.0+)?\\s*\\)$/i.test(bgColor)) {
          ctx.fillStyle = bgColor;
          ctx.fillRect(0, 0, w, h);
        }
        var bgImage = style.backgroundImage;
        if (bgImage && bgImage !== "none") {
          var layers = splitCssList(bgImage);
          for (var k = layers.length - 1; k >= 0; k--) {
            var layer = layers[k];
            var lin = /^linear-gradient\\(([\\s\\S]+)\\)$/i.exec(layer);
            if (lin) { paintLinearGradient(ctx, lin[1], w, h); continue; }
            var rad = /^radial-gradient\\(([\\s\\S]+)\\)$/i.exec(layer);
            if (rad) paintRadialGradient(ctx, rad[1], w, h);
          }
        }
      }
    } catch (_) {}
  }
  // 将源画布合成到不透明 2D 画布后再捕获，避免 alpha:true 的 WebGL 画布丢失 CSS 背景或在半透明边缘出现反预乘杂色。
  function createCompositedStream(sourceCanvas, record, quality) {
    if (typeof document.createElement !== "function") return null;
    var output = document.createElement("canvas");
    if (!output || typeof output.getContext !== "function" || typeof output.captureStream !== "function") return null;
    var srcW = Math.max(2, sourceCanvas.width || 2);
    var srcH = Math.max(2, sourceCanvas.height || 2);
    var is4k = quality === "4k";
    var maxLong = is4k ? 3840 : 2560;
    var maxShort = is4k ? 2160 : 1440;
    var rawScale = Math.min(maxLong / Math.max(srcW, srcH), maxShort / Math.min(srcW, srcH));
    var scale = is4k ? rawScale : Math.min(1, rawScale);
    var outW = Math.max(2, Math.round(srcW * scale / 2) * 2);
    var outH = Math.max(2, Math.round(srcH * scale / 2) * 2);
    output.width = outW;
    output.height = outH;
    var attached = false;
    if (document.body && typeof document.body.appendChild === "function") {
      try {
        if (typeof output.setAttribute === "function") {
          output.setAttribute("data-mp-recording-compositor", "1");
          output.setAttribute("aria-hidden", "true");
        }
        if (output.style) {
          output.style.cssText = "position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0.001;pointer-events:none;z-index:-1";
        }
        document.body.appendChild(output);
        attached = true;
      } catch (_) {}
    }
    var ctx = output.getContext("2d", { alpha: false });
    if (!ctx || typeof ctx.drawImage !== "function" || typeof ctx.fillRect !== "function") {
      if (attached && typeof output.remove === "function") output.remove();
      return null;
    }
    ctx.imageSmoothingEnabled = true;
    try { ctx.imageSmoothingQuality = "high"; } catch (_) {}
    var bgCanvas = document.createElement("canvas");
    var bgCtx = bgCanvas && typeof bgCanvas.getContext === "function" ? bgCanvas.getContext("2d", { alpha: false }) : null;
    if (bgCtx && typeof bgCtx.fillRect === "function") {
      bgCanvas.width = outW;
      bgCanvas.height = outH;
      paintResolvedBackground(bgCtx, sourceCanvas, outW, outH);
    } else {
      bgCanvas = null;
    }
    // 手动逐帧抓取：标签页切到后台或窗口被遮挡时浏览器不会自动采样画布，requestFrame() 仍能持续输出帧。
    var outputStream = null, captureTrack = null;
    try { outputStream = output.captureStream(0); } catch (_) { outputStream = null; }
    captureTrack = outputStream && outputStream.getVideoTracks ? outputStream.getVideoTracks()[0] : null;
    if (!captureTrack || typeof captureTrack.requestFrame !== "function") {
      if (outputStream && outputStream.getTracks) {
        try { outputStream.getTracks().forEach(function (track) { track.stop(); }); } catch (_) {}
      }
      outputStream = output.captureStream(30);
      captureTrack = null;
    }
    var stopped = false, rafId = 0, lastDraw = -Infinity;
    function drawFrame() {
      if (bgCanvas) ctx.drawImage(bgCanvas, 0, 0, outW, outH);
      else paintResolvedBackground(ctx, sourceCanvas, outW, outH);
      var sw = sourceCanvas.width || outW, sh = sourceCanvas.height || outH;
      if (sw > 0 && sh > 0) {
        var wRatio = outW / sw, hRatio = outH / sh;
        var dw = wRatio <= hRatio ? outW : (sw * outH) / sh;
        var dh = hRatio <= wRatio ? outH : (sh * outW) / sw;
        ctx.drawImage(sourceCanvas, (outW - dw) / 2, (outH - dh) / 2, dw, dh);
      }
      if (captureTrack) { try { captureTrack.requestFrame(); } catch (_) {} }
    }
    drawFrame();
    function tick(now) {
      if (stopped || record.discard || record.released) return;
      var ts = typeof now === "number" ? now : Date.now();
      if (ts - lastDraw >= 27) {
        lastDraw = ts;
        try { drawFrame(); } catch (_) {}
      }
      rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
    record.cleanups.push(function () {
      stopped = true;
      if (typeof cancelAnimationFrame === "function" && rafId) cancelAnimationFrame(rafId);
      if (attached && typeof output.remove === "function") output.remove();
    });
    return outputStream;
  }
  function nextFrame(record) {
    return new Promise(function (resolve, reject) {
      record.cleanups.push(function () { reject(new Error("录制已取消")); });
      requestAnimationFrame(function () { requestAnimationFrame(resolve); });
    });
  }
  window.addEventListener("message", async function (event) {
    var data = event.data;
    if (event.source !== window.parent || !data || data.type !== "mp-recording-command" || data.id !== cid) return;
    if (data.command === "cancel") {
      if (active && active.session === data.session) cancel(active);
      return;
    }
    if (data.command === "stop") {
      if (active && active.session === data.session && active.recorder && active.recorder.state !== "inactive") active.recorder.stop();
      return;
    }
    if (data.command !== "start" || active || typeof data.session !== "string") return;
    // 录制期间让预览页在后台继续驱动 requestAnimationFrame，避免切走标签页后画面停止更新。
    setRecordingActive(true);
    var quality = data.quality === "4k" ? "4k" : "2k";
    var videoBitsPerSecond = quality === "4k" ? 35000000 : 20000000;
    var record = { recorder: null, stream: null, audio: null, session: data.session, chunks: [], bytes: 0, discard: false, released: false, cleanups: [], encoderTimer: null };
    active = record;
    post("mp-recording-preparing", record.session);
    function fail(error) {
      if (record.discard || record.released) return;
      post("mp-recording-error", record.session, { message: error && error.message ? String(error.message).slice(0, 200) : "录制启动失败" });
      cancel(record);
    }
    try {
      if (typeof MediaRecorder === "undefined") throw new Error("当前浏览器不支持画布录制，请使用新版 Chrome、Edge 或 Safari");
      var canvas = await waitForCanvas(record);
      if (record.discard) return;
      if (typeof canvas.captureStream !== "function") throw new Error("当前浏览器不支持画布录制");
      record.stream = createCompositedStream(canvas, record, quality) || canvas.captureStream(30);
      record.audio = recordingAudio(record.stream);
      await waitForAudio(record);
      await nextFrame(record);
      if (record.discard) return;
      var hasAudio = !!record.audio;
      var formats = hasAudio
        ? ["video/mp4;codecs=avc1.640033,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
        : ["video/mp4;codecs=avc1.640033", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
      function startEncoder(from) {
        var recorder, index;
        for (index = from; index < formats.length; index++) {
          if (!MediaRecorder.isTypeSupported(formats[index])) continue;
          try { recorder = new MediaRecorder(record.stream, { mimeType: formats[index], videoBitsPerSecond: videoBitsPerSecond, audioBitsPerSecond: 192000 }); break; } catch (_) {}
        }
        if (!recorder) throw new Error("当前浏览器没有可用的视频编码器");
        record.recorder = recorder; record.chunks = []; record.bytes = 0;
        function retry(error) {
          if (record.discard || record.recorder !== recorder) return;
          clearTimeout(record.encoderTimer);
          record.recorder = null;
          if (recorder.state !== "inactive") { try { recorder.stop(); } catch (_) {} }
          if (!record.bytes && index + 1 < formats.length) {
            post("mp-recording-retrying", record.session, { message: "正在切换兼容的视频编码，请稍候" });
            try { startEncoder(index + 1); } catch (nextError) { fail(nextError); }
          } else fail(error);
        }
        recorder.onstart = function () {
          if (record.discard || record.recorder !== recorder) return;
          clearTimeout(record.encoderTimer);
          post("mp-recording-started", record.session);
          if (!hasAudio) post("mp-recording-audio-warning", record.session, { message: "当前浏览器无法捕获页面音频，本次仅录制画面" });
        };
        recorder.ondataavailable = function (event) {
          if (record.discard || record.recorder !== recorder || !event.data || !event.data.size) return;
          record.chunks.push(event.data); record.bytes += event.data.size;
          if (record.bytes >= 256 * 1024 * 1024 && recorder.state !== "inactive") {
            post("mp-recording-limit", record.session, { message: "录制达到 256 MB，已自动结束，请保存视频" }); recorder.stop();
          }
        };
        recorder.onerror = function (event) { retry(event && event.error || new Error("视频编码失败，请重试录制")); };
        recorder.onstop = async function () {
          if (record.recorder !== recorder) return;
          release(record);
          if (record.discard) return;
          try {
            var mimeType = recorder.mimeType || (record.chunks[0] && record.chunks[0].type) || "video/webm";
            var blob = new Blob(record.chunks, { type: mimeType });
            if (!blob.size) throw new Error("没有捕获到视频帧，请等待场景开始渲染后重试");
            var buffer = await blob.arrayBuffer();
            post("mp-recording-complete", record.session, { buffer: buffer, mimeType: mimeType }, [buffer]);
          } catch (error) { post("mp-recording-error", record.session, { message: error.message || "视频生成失败" }); }
        };
        record.encoderTimer = setTimeout(function () { retry(new Error("视频编码器初始化超时")); }, 6000);
        try {
          recorder.start(1000);
          record.stream.getVideoTracks().forEach(function (track) {
            if (typeof track.requestFrame === "function") { try { track.requestFrame(); } catch (_) {} }
          });
        } catch (error) { retry(error); }
      }
      startEncoder(0);
    } catch (error) { fail(error); }
  });
  window.addEventListener("pagehide", function () {
    if (active) {
      post("mp-recording-error", active.session, { message: "预览已关闭或重新加载，录制已停止" });
      cancel(active);
    }
  });
})();</script>`;
}
