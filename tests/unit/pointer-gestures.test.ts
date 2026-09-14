import { describe, expect, it } from "vitest";
import {
  createDoubleTapDetector,
  draggedScroll,
  resolveTimelinePinch,
} from "@/ui/common/pointerGestures";
import { isMotionFrameDue } from "@/ui/common/motionPreference";

describe("pointer gesture math", () => {
  it("turns a one-finger content drag into bounded viewport scrolling", () => {
    expect(draggedScroll({ x: 120, y: 80 }, { x: 40, y: 30 }, { x: 10, y: 90 })).toEqual({
      x: 150,
      y: 20,
    });
    expect(draggedScroll({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 100, y: 100 })).toEqual({
      x: 0,
      y: 0,
    });
  });

  it("anchors horizontal pinch zoom beneath the moving midpoint", () => {
    const result = resolveTimelinePinch(
      {
        first: { x: 200, y: 100 },
        second: { x: 300, y: 100 },
        zoomX: 40,
        scrollX: 120,
        contentInsetX: 160,
      },
      { x: 150, y: 100 },
      { x: 350, y: 100 },
    );

    expect(result.zoomX).toBe(80);
    expect(result.scrollX).toBe(330);
  });

  it("recognizes only nearby taps inside the time window", () => {
    const detector = createDoubleTapDetector();
    expect(detector.push({ x: 10, y: 10, time: 100 })).toBe(false);
    expect(detector.push({ x: 12, y: 11, time: 350 })).toBe(true);
    expect(detector.push({ x: 10, y: 10, time: 1_000 })).toBe(false);
    expect(detector.push({ x: 100, y: 100, time: 1_100 })).toBe(false);
    expect(detector.push({ x: 101, y: 100, time: 1_500 })).toBe(false);
  });

  it("limits reduced-motion animation frames to about ten per second", () => {
    expect(isMotionFrameDue(false, 90, 91)).toBe(true);
    expect(isMotionFrameDue(true, null, 10)).toBe(true);
    expect(isMotionFrameDue(true, 10, 109)).toBe(false);
    expect(isMotionFrameDue(true, 10, 110)).toBe(true);
  });
});
