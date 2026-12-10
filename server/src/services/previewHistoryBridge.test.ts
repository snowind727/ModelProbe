import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { buildPreviewHistoryBridge } from "../../../shared/previewHistoryBridge";

class PreviewElement {
  parentElement: PreviewElement | null = null;
  scrollTop = 0;
  scrollHeight = 500;
  clientHeight = 500;
  overflowY = "visible";
}
function environment(channel = "preview", touchOnEnd = false) {
  type Input = {
    target: PreviewElement; defaultPrevented: boolean; preventDefault(): void;
    deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; shiftKey: boolean;
    touches: Array<{ screenY: number; clientY: number }>;
  };
  const handlers = new Map<string, (event: Input) => void>();
  const messages: Array<{ type: string; id: string; delta: number }> = [];
  const root = new PreviewElement(), child = new PreviewElement();
  child.parentElement = root;
  const code = buildPreviewHistoryBridge(channel, touchOnEnd).match(/<script>([\s\S]*)<\/script>/)![1];
  vm.runInNewContext(code, {
    Element: PreviewElement, document: { scrollingElement: root }, innerHeight: 500,
    getComputedStyle: (node: PreviewElement) => node,
    addEventListener: (type: string, handler: (event: Input) => void) => handlers.set(type, handler),
    parent: { postMessage: (message: (typeof messages)[number]) => messages.push(message) },
  });
  const emit = (type: string, data: Partial<Input> = {}) => {
    const event: Input = {
      target: child, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; },
      deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, shiftKey: false, touches: [], ...data,
    };
    handlers.get(type)!(event);
    return event;
  };
  return { root, child, messages, emit };
}

test("iframe wheel scrolls its content before forwarding history navigation at a boundary", () => {
  const { root, messages, emit } = environment();
  root.scrollHeight = 1000;
  assert.equal(emit("wheel").defaultPrevented, false);
  assert.equal(messages.length, 0);
  root.scrollTop = 500;
  assert.equal(emit("wheel").defaultPrevented, true);
  assert.equal(messages[0].delta, 100);
  assert.equal(emit("wheel", { deltaY: -100 }).defaultPrevented, false);
  root.scrollTop = 0;
  assert.equal(emit("wheel", { deltaY: -100 }).defaultPrevented, true);
  assert.equal(messages[1].delta, -100);
});

test("nested scrollable controls retain their wheel scrolling", () => {
  const { root, child, messages, emit } = environment();
  const panel = new PreviewElement();
  panel.parentElement = root; child.parentElement = panel;
  panel.overflowY = "auto"; panel.scrollHeight = 1000; panel.scrollTop = 200;
  assert.equal(emit("wheel").defaultPrevented, false);
  assert.equal(messages.length, 0);
  panel.scrollTop = 500;
  assert.equal(emit("wheel").defaultPrevented, true);
  assert.equal(messages.length, 1);
});

test("zoom, horizontal gestures and gestures handled by generated controls are preserved", () => {
  const { messages, emit } = environment();
  emit("wheel", { ctrlKey: true });
  emit("wheel", { shiftKey: true });
  emit("wheel", { deltaX: 200 });
  emit("wheel", { defaultPrevented: true });
  assert.equal(messages.length, 0);
});

test("touch direction remains stable when paging moves the iframe under the finger", () => {
  const { messages, emit } = environment();
  emit("touchstart", { touches: [{ screenY: 500, clientY: 500 }] });
  emit("touchmove", { touches: [{ screenY: 480, clientY: 480 }] });
  emit("touchmove", { touches: [{ screenY: 460, clientY: 760 }] });
  emit("touchmove", { touches: [{ screenY: 440, clientY: 440 }] });
  assert.deepEqual(messages.map((message) => message.delta), [20, 20, 20]);
  emit("touchend");
  emit("touchmove", { touches: [{ screenY: 420, clientY: 420 }] });
  assert.equal(messages.length, 3);
});

test("wheel units normalize to pixels and channel names cannot break out of the script", () => {
  const channel = "preview</script><script>throw 1</script>";
  const { messages, emit } = environment(channel);
  emit("wheel", { deltaY: 3, deltaMode: 1 });
  emit("wheel", { deltaY: 1, deltaMode: 2 });
  assert.deepEqual(messages.map((message) => message.delta), [48, 500]);
  assert.equal(messages[0].id, channel);
  assert.equal(buildPreviewHistoryBridge(channel).split("</script>").length, 2);
});


test("inline preview defers navigation until touch end so the active iframe document survives the gesture", () => {
  const { messages, emit } = environment("inline", true);
  emit("touchstart", { touches: [{ screenY: 500, clientY: 500 }] });
  emit("touchmove", { touches: [{ screenY: 480, clientY: 480 }] });
  emit("touchmove", { touches: [{ screenY: 450, clientY: 450 }] });
  assert.equal(messages.length, 0, "do not reload the touched document mid-gesture");
  emit("touchend");
  assert.deepEqual(messages.map((message) => message.delta), [50]);
  emit("touchend");
  assert.equal(messages.length, 1, "the gesture publishes only once");
});

test("cancelled gestures and scrolling within preview content do not cause deferred navigation", () => {
  const { root, messages, emit } = environment("inline", true);
  emit("touchstart", { touches: [{ screenY: 500, clientY: 500 }] });
  emit("touchmove", { touches: [{ screenY: 450, clientY: 450 }] });
  emit("touchcancel"); emit("touchend");
  assert.equal(messages.length, 0);
  root.scrollHeight = 1000;
  emit("touchstart", { touches: [{ screenY: 500, clientY: 500 }] });
  assert.equal(emit("touchmove", { touches: [{ screenY: 450, clientY: 450 }] }).defaultPrevented, false);
  emit("touchend");
  assert.equal(messages.length, 0);
  root.scrollTop = 500;
  emit("touchstart", { touches: [{ screenY: 500, clientY: 500 }] });
  emit("touchmove", { touches: [{ screenY: 450, clientY: 450 }] });
  emit("touchend");
  assert.deepEqual(messages.map((message) => message.delta), [50]);
});
