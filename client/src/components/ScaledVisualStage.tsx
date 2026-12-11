import type { VisualRenderMode } from "@shared/types";
import { useLayoutEffect, useRef, useState } from "react";
import { VisualStage } from "./VisualStage";

export interface PreviewViewport { width: number; height: number }

/** Keep the original page viewport and uniformly scale the entire interactive preview. */
export function ScaledVisualStage({ mode, code, viewport, paused = false }: { mode: VisualRenderMode; code: string; viewport: PreviewViewport; paused?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = Math.max(0, Math.min(size.width / viewport.width, size.height / viewport.height));
  return <div ref={containerRef} data-scaled-preview className="flex h-full w-full items-center justify-center overflow-hidden bg-panel">
    <div className="relative shrink-0" style={{ width: viewport.width * scale, height: viewport.height * scale }}>
      <div className="absolute left-0 top-0 origin-top-left" style={{ width: viewport.width, height: viewport.height, transform: `scale(${scale})` }}>
        <VisualStage mode={mode} code={code} fullHeight paused={paused} maxPixelRatio={mode === "3d" ? 1 : undefined} />
      </div>
    </div>
  </div>;
}
