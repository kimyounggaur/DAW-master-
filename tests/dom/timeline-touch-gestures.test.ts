import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { attachClipDragHandler } from "@/ui/timeline/ClipDragHandler";
import type { HitResult, TimelineCanvas } from "@/ui/timeline/TimelineCanvas";
import { makeProject } from "../helpers/makeProject";

function touchEvent(
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number,
): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId,
    pointerType: "touch",
    clientX,
    clientY,
  });
}

function makeTimeline(hit: HitResult): TimelineCanvas {
  return {
    hitTest: vi.fn(() => hit),
    setDragOverlay: vi.fn(),
    getTrackAtViewportY: vi.fn(() => useProjectStore.getState().project.tracks[0] ?? null),
  } as unknown as TimelineCanvas;
}

describe("timeline touch gestures", () => {
  let canvas: HTMLCanvasElement;
  let cleanups: Array<() => void>;

  beforeEach(() => {
    canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 800,
      bottom: 400,
      width: 800,
      height: 400,
      toJSON: () => ({}),
    });
    document.body.append(canvas);
    cleanups = [];
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "track-a",
            type: "instrument",
            clips: [{ id: "clip-a", type: "midi", startBeat: 0 }],
          },
        ],
      }),
    });
    useUiStore.setState({
      zoomX: 32,
      zoomY: 64,
      scrollX: 10,
      scrollY: 20,
      selectedTrackId: null,
      selectedClipIds: new Set(),
      snap: "1/16",
    });
    useHistoryStore.getState().clear();
  });

  afterEach(() => {
    for (const cleanup of cleanups) cleanup();
    vi.useRealTimers();
    canvas.remove();
  });

  it("pans the viewport with one finger before the long-press threshold", () => {
    const detach = attachClipDragHandler(
      canvas,
      makeTimeline({ kind: "empty", trackId: "track-a", beat: 2 }),
      { onContextMenu: vi.fn() },
    );
    cleanups.push(detach);

    canvas.dispatchEvent(touchEvent("pointerdown", 1, 220, 120));
    canvas.dispatchEvent(touchEvent("pointermove", 1, 180, 90));
    canvas.dispatchEvent(touchEvent("pointerup", 1, 180, 90));

    expect(useUiStore.getState().scrollX).toBe(50);
    expect(useUiStore.getState().scrollY).toBe(50);
  });

  it("performs anchored horizontal zoom with two fingers", () => {
    const detach = attachClipDragHandler(
      canvas,
      makeTimeline({ kind: "empty", trackId: "track-a", beat: 2 }),
      { onContextMenu: vi.fn() },
    );
    cleanups.push(detach);

    canvas.dispatchEvent(touchEvent("pointerdown", 1, 200, 100));
    canvas.dispatchEvent(touchEvent("pointerdown", 2, 300, 100));
    canvas.dispatchEvent(touchEvent("pointermove", 1, 150, 100));

    expect(useUiStore.getState().zoomX).toBe(48);
    expect(useUiStore.getState().scrollX).toBeGreaterThan(10);
  });

  it("opens context on a held tap and moves a clip after hold-and-drag", () => {
    vi.useFakeTimers();
    const onContextMenu = vi.fn();
    const timeline = makeTimeline({ kind: "clip", clipId: "clip-a", handle: "body" });
    const detach = attachClipDragHandler(canvas, timeline, { onContextMenu });
    cleanups.push(detach);

    canvas.dispatchEvent(touchEvent("pointerdown", 1, 220, 80));
    vi.advanceTimersByTime(451);
    canvas.dispatchEvent(touchEvent("pointerup", 1, 220, 80));
    expect(onContextMenu).toHaveBeenCalledTimes(1);

    canvas.dispatchEvent(touchEvent("pointerdown", 2, 220, 80));
    vi.advanceTimersByTime(451);
    canvas.dispatchEvent(touchEvent("pointermove", 2, 284, 80));
    canvas.dispatchEvent(touchEvent("pointerup", 2, 284, 80));

    expect(useProjectStore.getState().project.clips["clip-a"]?.startBeat).toBe(2);
    expect(onContextMenu).toHaveBeenCalledTimes(1);
  });
});
