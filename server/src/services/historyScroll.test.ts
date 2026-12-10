import assert from "node:assert/strict";
import test from "node:test";
import { createHistoryScrollGesture } from "../../../shared/historyScroll";

test("a large wheel gesture and its momentum advance exactly one result", () => {
  const scroll = createHistoryScrollGesture();
  assert.equal(scroll(2000, 0), 1);
  assert.deepEqual([20, 40, 80, 140, 240].map((time) => scroll(200, time)), [0, 0, 0, 0, 0]);
  assert.equal(scroll(100, 500), 1, "a fresh gesture reaches the following result");
});

test("small trackpad deltas accumulate but incidental movement does not switch results", () => {
  const scroll = createHistoryScrollGesture();
  assert.deepEqual([5, 10, 20, 1].map((delta, index) => scroll(delta, index * 20)), [0, 0, 0, 1]);
  assert.equal(scroll(20, 400), 0, "a new gesture starts with a fresh threshold");
  assert.equal(scroll(16, 420), 1);
});

test("reversing direction can immediately return to the previous result", () => {
  const scroll = createHistoryScrollGesture();
  assert.equal(scroll(1000, 0), 1);
  assert.equal(scroll(-1000, 50), -1);
  assert.equal(scroll(-1000, 100), 0);
  assert.equal(scroll(1000, 120), 1);
});

test("invalid and zero deltas do not navigate or poison a gesture", () => {
  const scroll = createHistoryScrollGesture();
  assert.deepEqual([NaN, Infinity, -Infinity, 0].map((delta) => scroll(delta, 0)), [0, 0, 0, 0]);
  assert.equal(scroll(40, 0), 1);
  assert.equal(scroll(NaN, 100), 0);
  assert.equal(scroll(40, 150), 0);
});
