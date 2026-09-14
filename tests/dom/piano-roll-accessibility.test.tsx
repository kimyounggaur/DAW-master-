import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { PianoRoll } from "@/ui/pianoRoll/PianoRoll";
import { makeProject } from "../helpers/makeProject";

function pointerDown(pointerType: string, clientX: number, clientY: number): PointerEvent {
  return new PointerEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType,
    clientX,
    clientY,
  });
}

describe("piano roll accessibility", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      value: true,
    });
    const context = new Proxy<Record<PropertyKey, unknown>>(
      {},
      {
        get(target, property) {
          if (!(property in target)) target[property] = vi.fn();
          return target[property];
        },
        set(target, property, value) {
          target[property] = value;
          return true;
        },
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLDivElement.prototype, "getBoundingClientRect").mockReturnValue({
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
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: true,
        media: "(max-width: 767px)",
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    useHistoryStore.getState().clear();
    useProjectStore.setState({
      project: makeProject({
        notes: [
          {
            id: "note-a",
            pitch: 60,
            startBeat: 0,
            lengthBeats: 0.5,
            velocity: 0.8,
          },
        ],
      }),
    });
    useUiStore.setState({
      selectedNoteIds: new Set(),
      selectedClipIds: new Set(["track-1-clip-1"]),
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("exposes Korean note details and moves the focused note with arrows", () => {
    act(() => root.render(<PianoRoll clipId="track-1-clip-1" />));
    expect(container.querySelector('[role="application"]')).not.toBeNull();
    const noteButton = container.querySelector<HTMLButtonElement>('[data-a11y-note="note-a"]');
    expect(noteButton?.getAttribute("aria-label")).toContain("C4 노트");

    act(() => {
      noteButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    const clip = useProjectStore.getState().project.clips["track-1-clip-1"];
    expect(clip?.type === "midi" ? clip.notes[0]?.pitch : null).toBe(61);
  });

  it("limits every compact pointer type to simple note delete and add", () => {
    act(() => root.render(<PianoRoll clipId="track-1-clip-1" />));
    const canvas = container.querySelector<HTMLCanvasElement>("canvas");
    if (!canvas) throw new Error("Piano roll canvas was not rendered");

    act(() => canvas.dispatchEvent(pointerDown("mouse", 70, 180)));
    let clip = useProjectStore.getState().project.clips["track-1-clip-1"];
    expect(clip?.type === "midi" ? clip.notes : []).toHaveLength(0);

    act(() => canvas.dispatchEvent(pointerDown("pen", 108, 180)));
    clip = useProjectStore.getState().project.clips["track-1-clip-1"];
    expect(clip?.type === "midi" ? clip.notes : []).toMatchObject([
      { pitch: 60, startBeat: 1, lengthBeats: 0.25 },
    ]);
  });
});
