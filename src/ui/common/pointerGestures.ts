export interface GesturePoint {
  readonly x: number;
  readonly y: number;
}

export interface TimelinePinchStart {
  readonly first: GesturePoint;
  readonly second: GesturePoint;
  readonly zoomX: number;
  readonly scrollX: number;
  readonly contentInsetX: number;
}

export interface TimelinePinchResult {
  readonly zoomX: number;
  readonly scrollX: number;
}

export interface TapSample extends GesturePoint {
  readonly time: number;
}

export interface DoubleTapDetector {
  push(sample: TapSample): boolean;
  reset(): void;
}

export function pointDistance(first: GesturePoint, second: GesturePoint): number {
  return Math.hypot(second.x - first.x, second.y - first.y);
}

export function draggedScroll(
  startScroll: GesturePoint,
  startPointer: GesturePoint,
  currentPointer: GesturePoint,
): GesturePoint {
  return {
    x: Math.max(0, startScroll.x + startPointer.x - currentPointer.x),
    y: Math.max(0, startScroll.y + startPointer.y - currentPointer.y),
  };
}

/** Keeps the beat beneath the moving pinch midpoint visually anchored. */
export function resolveTimelinePinch(
  start: TimelinePinchStart,
  first: GesturePoint,
  second: GesturePoint,
  minZoom = 4,
  maxZoom = 256,
): TimelinePinchResult {
  const startDistance = Math.max(1, pointDistance(start.first, start.second));
  const currentDistance = Math.max(1, pointDistance(first, second));
  const zoomX = Math.max(
    minZoom,
    Math.min(maxZoom, (start.zoomX * currentDistance) / startDistance),
  );
  const startCenterX = (start.first.x + start.second.x) / 2;
  const currentCenterX = (first.x + second.x) / 2;
  const anchorBeat = (startCenterX - start.contentInsetX + start.scrollX) / start.zoomX;
  return {
    zoomX,
    scrollX: Math.max(0, anchorBeat * zoomX - (currentCenterX - start.contentInsetX)),
  };
}

export function createDoubleTapDetector(maxDelayMs = 320, maxDistancePx = 24): DoubleTapDetector {
  let previous: TapSample | null = null;
  return {
    push(sample) {
      const isDoubleTap =
        previous !== null &&
        sample.time >= previous.time &&
        sample.time - previous.time <= maxDelayMs &&
        pointDistance(previous, sample) <= maxDistancePx;
      previous = isDoubleTap ? null : sample;
      return isDoubleTap;
    },
    reset() {
      previous = null;
    },
  };
}
