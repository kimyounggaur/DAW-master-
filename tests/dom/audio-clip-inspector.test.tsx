import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { Inspector } from "@/ui/inspector/Inspector";
import { makeProject } from "../helpers/makeProject";

describe("audio clip inspector", () => {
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

    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "audio-clip",
                type: "audio",
                lengthBeats: 8,
                gainDb: -3,
                offsetBeats: 1,
                fadeInBeats: 0.25,
                fadeOutBeats: 0.5,
                pitchSemitones: 2,
              },
            ],
          },
        ],
      }),
    });
    useUiStore.setState({
      selectedTrackId: "audio-track",
      selectedClipIds: new Set(["audio-clip"]),
      selectedNoteIds: new Set(),
    });

    act(() => root.render(<Inspector />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  function input(id: string): HTMLInputElement {
    const element = container.querySelector<HTMLInputElement>(`#${id}`);
    if (!element) throw new Error(`missing input: ${id}`);
    return element;
  }

  function enterValue(id: string, value: string): void {
    const element = input(id);
    const nativeSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    if (!nativeSetter) throw new Error("input value setter is unavailable");

    act(() => {
      nativeSetter.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("shows bounded, labelled audio controls and the Varispeed duration notice", () => {
    expect(input("audio-clip-gain").labels?.[0]?.textContent).toBe("게인 (dB)");
    expect(input("audio-clip-gain").min).toBe("-60");
    expect(input("audio-clip-gain").max).toBe("12");
    expect(input("audio-clip-gain").step).toBe("0.5");

    expect(input("audio-clip-offset").min).toBe("0");
    expect(input("audio-clip-offset").step).toBe("0.25");
    expect(input("audio-clip-fade-in").max).toBe("8");
    expect(input("audio-clip-fade-out").step).toBe("0.125");
    expect(input("audio-clip-pitch").min).toBe("-24");
    expect(input("audio-clip-pitch").max).toBe("24");
    expect(input("audio-clip-pitch").getAttribute("aria-describedby")).toBe(
      "audio-clip-pitch-note",
    );

    const notice = container.querySelector("#audio-clip-pitch-note");
    expect(notice?.getAttribute("role")).toBe("note");
    expect(notice?.textContent).toContain("Varispeed");
    expect(notice?.textContent).toContain("재생 길이도 함께 변합니다");
    expect(notice?.textContent).toContain("타임 스트레치는 포함되지 않습니다");
  });

  it("updates every audio property through the project store and clamps bounds", () => {
    enterValue("audio-clip-gain", "-72");
    enterValue("audio-clip-offset", "-4");
    enterValue("audio-clip-fade-in", "0.75");
    enterValue("audio-clip-fade-out", "1.25");
    enterValue("audio-clip-pitch", "30");

    const clip = useProjectStore.getState().project.clips["audio-clip"];
    expect(clip?.type).toBe("audio");
    if (!clip || clip.type !== "audio") return;

    expect(clip.gainDb).toBe(-60);
    expect(clip.offsetBeats).toBe(0);
    expect(clip.fadeInBeats).toBe(0.75);
    expect(clip.fadeOutBeats).toBe(1.25);
    expect(clip.pitchSemitones).toBe(24);
  });
});
