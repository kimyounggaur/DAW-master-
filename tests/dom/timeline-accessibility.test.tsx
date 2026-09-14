import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { TimelineAccessibility } from "@/ui/timeline/TimelineAccessibility";
import { makeProject } from "../helpers/makeProject";

describe("timeline accessibility DOM", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      value: true,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    useHistoryStore.getState().clear();
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "instrument-a",
            type: "instrument",
            name: "리드",
            clips: [{ id: "clip-a", type: "midi", name: "멜로디", startBeat: 1 }],
          },
          { id: "audio", type: "audio", name: "보컬" },
          { id: "instrument-b", type: "instrument", name: "패드" },
        ],
      }),
    });
    useUiStore.setState({
      selectedTrackId: null,
      selectedClipIds: new Set(),
      selectedNoteIds: new Set(),
      snap: "1/16",
      bottomTab: "device",
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("exposes track then clip buttons and synchronizes focus", () => {
    const onFocusChange = vi.fn();
    act(() => root.render(<TimelineAccessibility onFocusChange={onFocusChange} />));

    const trackButton = container.querySelector<HTMLButtonElement>(
      '[data-a11y-track="instrument-a"]',
    );
    const clipButton = container.querySelector<HTMLButtonElement>('[data-a11y-clip="clip-a"]');
    expect(trackButton?.nextElementSibling?.querySelector("button")).toBe(clipButton);
    expect(clipButton?.getAttribute("aria-label")).toContain("멜로디 클립");

    act(() => clipButton?.focus());
    expect(onFocusChange).toHaveBeenLastCalledWith({
      trackId: "instrument-a",
      clipId: "clip-a",
    });
    act(() => clipButton?.click());
    expect(useUiStore.getState().selectedClipIds.has("clip-a")).toBe(true);
  });

  it("moves a clip to the next compatible track and opens its editor", () => {
    act(() => root.render(<TimelineAccessibility onFocusChange={vi.fn()} />));
    const clipButton = container.querySelector<HTMLButtonElement>('[data-a11y-clip="clip-a"]');

    act(() => {
      clipButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(useProjectStore.getState().project.clips["clip-a"]?.trackId).toBe("instrument-b");

    const movedButton = container.querySelector<HTMLButtonElement>('[data-a11y-clip="clip-a"]');
    act(() => {
      movedButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(useUiStore.getState().bottomTab).toBe("piano");
    expect(useUiStore.getState().selectedClipIds.has("clip-a")).toBe(true);
  });

  it("creates and deletes a compatible clip from keyboard-operable controls", () => {
    act(() => root.render(<TimelineAccessibility onFocusChange={vi.fn()} />));
    const createButton = container.querySelector<HTMLButtonElement>(
      '[data-a11y-create-clip="instrument-b"]',
    );
    expect(createButton?.getAttribute("aria-label")).toContain("클립 만들기");

    act(() => createButton?.click());
    const project = useProjectStore.getState().project;
    const createdId = project.tracks.find((track) => track.id === "instrument-b")?.timelineClips[0];
    expect(createdId).toBeTruthy();
    expect(createdId ? project.clips[createdId]?.type : null).toBe("midi");

    const createdButton = container.querySelector<HTMLButtonElement>(
      `[data-a11y-clip="${createdId}"]`,
    );
    act(() => {
      createdButton?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Delete",
          bubbles: true,
        }),
      );
    });
    expect(
      createdId ? useProjectStore.getState().project.clips[createdId] : undefined,
    ).toBeUndefined();
    expect(useUiStore.getState().selectedClipIds.size).toBe(0);
  });
});
