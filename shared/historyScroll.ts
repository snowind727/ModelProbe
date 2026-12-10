/** A trackpad gesture (including its momentum) advances at most one history item. */
export function createHistoryScrollGesture() {
  let lastTime = Number.NEGATIVE_INFINITY;
  let direction = 0;
  let distance = 0;
  let consumed = false;
  return (delta: number, time: number): number => {
    if (!Number.isFinite(delta) || !delta) return 0;
    const nextDirection = Math.sign(delta);
    if (time - lastTime > 180 || direction !== nextDirection) {
      distance = 0;
      consumed = false;
    }
    direction = nextDirection;
    lastTime = time;
    distance += Math.abs(delta);
    if (consumed || distance < 36) return 0;
    consumed = true;
    return direction;
  };
}
