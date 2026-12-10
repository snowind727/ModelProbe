import { GripVertical } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

interface Props {
  id: string;
  ids: string[];
  onSwap: (source: string, target: string) => void;
  children: (handle: ReactNode) => ReactNode;
}

export function ReorderableCard({ id, ids, onSwap, children }: Props) {
  const drag = useRef<{ startX: number; startY: number; x: number; y: number; active: boolean; target: string | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const highlighted = useRef<HTMLElement | null>(null);
  const animationFrame = useRef<number | null>(null);

  useEffect(() => () => {
    if (animationFrame.current !== null) cancelAnimationFrame(animationFrame.current);
    highlighted.current?.removeAttribute("data-card-drop-target");
    if (drag.current?.active) document.documentElement.removeAttribute("data-card-dragging");
  }, []);

  function highlightTarget() {
    const state = drag.current;
    if (!state) return;
    const target = document.elementFromPoint(state.x, state.y)?.closest<HTMLElement>("[data-arena-card-id]");
    const targetId = target?.dataset.arenaCardId;
    highlighted.current?.removeAttribute("data-card-drop-target");
    const valid = !!target && targetId !== id && ids.includes(targetId ?? "");
    highlighted.current = valid ? target : null;
    highlighted.current?.setAttribute("data-card-drop-target", "true");
    state.target = valid ? targetId! : null;
  }

  function autoScroll() {
    const state = drag.current;
    if (!state?.active) return;
    // Allow a card to reach rows outside the viewport while the pointer is captured.
    const edge = 72;
    const delta = state.y < edge ? -Math.ceil((edge - state.y) / 4)
      : state.y > window.innerHeight - edge ? Math.ceil((state.y - window.innerHeight + edge) / 4) : 0;
    if (delta) window.scrollBy(0, delta);
    highlightTarget();
    animationFrame.current = requestAnimationFrame(autoScroll);
  }

  function clear() {
    highlighted.current?.removeAttribute("data-card-drop-target");
    highlighted.current = null;
    drag.current = null;
    document.documentElement.removeAttribute("data-card-dragging");
    if (animationFrame.current !== null) cancelAnimationFrame(animationFrame.current);
    animationFrame.current = null;
    setDragging(false);
  }

  const handle = (
    <button
      type="button"
      aria-label="拖动卡片交换位置"
      title="拖动交换位置，也可使用方向键"
      data-export-ignore="true"
      className="-ml-1 inline-flex h-7 w-4 shrink-0 touch-none items-center justify-center rounded text-fg-faint transition-colors hover:bg-surface hover:text-fg-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 active:cursor-grabbing sm:cursor-grab"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false, target: null };
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state) return;
        if (!state.active && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < 6) return;
        state.x = event.clientX;
        state.y = event.clientY;
        state.active = true;
        document.documentElement.setAttribute("data-card-dragging", "true");
        setDragging(true);
        highlightTarget();
        if (animationFrame.current === null) animationFrame.current = requestAnimationFrame(autoScroll);
      }}
      onPointerUp={(event) => {
        if (drag.current?.active && drag.current.target) {
          onSwap(id, drag.current.target);
          setAnnouncement(`已交换到第 ${ids.indexOf(drag.current.target) + 1} 个位置`);
        }
        clear();
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
      onKeyDown={(event) => {
        const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
        if (!direction) return;
        event.preventDefault();
        const index = ids.indexOf(id) + direction;
        if (index >= 0 && index < ids.length) {
          onSwap(id, ids[index]);
          setAnnouncement(`已交换到第 ${index + 1} 个位置`);
        }
      }}
    >
      <GripVertical size={14} />
    </button>
  );

  return (
    <div data-arena-card-id={id}
      className={`relative flex min-w-0 flex-col rounded-2xl transition-shadow [&>article]:flex-1 data-[card-drop-target=true]:ring-2 data-[card-drop-target=true]:ring-accent ${dragging ? "z-10 ring-2 ring-accent/50 opacity-70" : ""}`}>
      {children(handle)}
      <span className="sr-only" role="status">{announcement}</span>
    </div>
  );
}
