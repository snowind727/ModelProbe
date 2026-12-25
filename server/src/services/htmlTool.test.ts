import assert from "node:assert/strict";
import test from "node:test";
import { deriveRecordingLabel, detectHtmlCaptureMode, isSupportedHtmlFile } from "../../../shared/htmlTool";

test("detectHtmlCaptureMode prefers 3d canvas recording for Three.js, WebGL, and Canvas HTML", () => {
  assert.deepEqual(
    detectHtmlCaptureMode('<!doctype html><script type="module">import * as THREE from "three";</script>'),
    { renderMode: "3d", captureKind: "canvas" },
  );
  assert.deepEqual(
    detectHtmlCaptureMode('<script src="https://unpkg.com/three@0.160.0/build/three.min.js"></script>'),
    { renderMode: "3d", captureKind: "canvas" },
  );
  assert.deepEqual(
    detectHtmlCaptureMode('<canvas id="stage"></canvas><script>const gl = stage.getContext("webgl2");</script>'),
    { renderMode: "3d", captureKind: "canvas" },
  );
  assert.deepEqual(
    detectHtmlCaptureMode('<script>const c = document.createElement("canvas"); const ctx = c.getContext("2d");</script>'),
    { renderMode: "3d", captureKind: "canvas" },
  );
});

test("detectHtmlCaptureMode selects html viewport recording for pure DOM/CSS pages", () => {
  assert.deepEqual(
    detectHtmlCaptureMode("<!doctype html><html><body><h1>Pomodoro Timer</h1><div class='clock'>25:00</div></body></html>"),
    { renderMode: "html", captureKind: "html" },
  );
});

test("isSupportedHtmlFile accepts .html, .htm, and text/html MIME types", () => {
  assert.equal(isSupportedHtmlFile({ name: "scene.html", type: "" }), true);
  assert.equal(isSupportedHtmlFile({ name: "SCENE.HTM", type: "application/octet-stream" }), true);
  assert.equal(isSupportedHtmlFile({ name: "untitled", type: "text/html" }), true);
  assert.equal(isSupportedHtmlFile({ name: "notes.txt", type: "text/plain" }), false);
  assert.equal(isSupportedHtmlFile({ name: "script.js", type: "application/javascript" }), false);
});

test("deriveRecordingLabel strips extension and falls back to HTML title", () => {
  assert.equal(deriveRecordingLabel("coder-study-3d.html", "<title>Ignored</title>"), "coder-study-3d");
  assert.equal(deriveRecordingLabel("demo.HTM", ""), "demo");
  assert.equal(deriveRecordingLabel("", "<html><head><title>  Neon   City 3D </title></head></html>"), "Neon City 3D");
  assert.equal(deriveRecordingLabel("", "<div>no title</div>"), "3D场景录制");
});
