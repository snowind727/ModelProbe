// Generated HTML often locks viewport scrolling even when its controls overflow.
// Keep scrolling inside the sandbox and preserve centering while content fits.
export const HTML_PREVIEW_LAYOUT_SHIM = `<style>
html { overflow: auto !important; }
body { overflow: visible !important; }
</style><script>
addEventListener("DOMContentLoaded", function () {
  [document.documentElement, document.body].forEach(function (element) {
    if (!element) return;
    var layout = getComputedStyle(element);
    if (!/^(inline-)?(flex|grid)$/.test(layout.display)) return;
    ["justify-content", "align-items", "align-content"].forEach(function (property) {
      if (layout.getPropertyValue(property) === "center") {
        element.style.setProperty(property, "safe center", "important");
      }
    });
  });
}, { once: true });
</script>`;
