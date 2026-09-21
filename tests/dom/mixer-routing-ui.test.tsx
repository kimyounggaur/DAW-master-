import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { resetRecordingRuntime, useRecordingStore } from "@/state/recordingStore";
import { Mixer } from "@/ui/mixer/Mixer";
import { makeProject } from "../helpers/makeProject";

vi.mock("@/ui/common/Meter", () => ({
  Meter: ({ trackId }: { trackId: string }) => <div data-meter={trackId} />,
}));

describe("mixer routing controls", () => {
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
    resetRecordingRuntime();
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          { id: "source", type: "audio", name: "Source", mixer: { volumeDb: -12 } },
          { id: "reverb", type: "bus", name: "Reverb" },
        ],
      }),
      projectLoadRevision: 0,
    });
    useUiStore.setState({
      selectedTrackId: null,
      selectedClipIds: new Set(),
      selectedNoteIds: new Set(),
      toast: null,
    });

    act(() => root.render(<Mixer />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  function buttonWithText(text: string): HTMLButtonElement {
    const button = [...container.querySelectorAll("button")].find((candidate) =>
      candidate.textContent?.includes(text),
    );
    if (!button) throw new Error(`missing button: ${text}`);
    return button;
  }

  it("creates a bus and exposes send target, dB, and pre/post controls", () => {
    const busCount = useProjectStore
      .getState()
      .project.tracks.filter((track) => track.type === "bus").length;
    act(() => buttonWithText("+ Bus").click());
    expect(
      useProjectStore.getState().project.tracks.filter((track) => track.type === "bus"),
    ).toHaveLength(busCount + 1);

    act(() => {
      const sourceStrip = container.querySelector<HTMLElement>('[aria-label="Source 채널"]');
      const addButton = [...(sourceStrip?.querySelectorAll("button") ?? [])].find((candidate) =>
        candidate.textContent?.includes("+ Send"),
      );
      addButton?.click();
    });

    expect(container.querySelector('[aria-label="Source 센드 대상"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Source 센드 레벨 (dB)"]')).not.toBeNull();
    const position = container.querySelector<HTMLButtonElement>(
      '[aria-label="Source 센드 페이더 후"]',
    );
    expect(position?.getAttribute("aria-pressed")).toBe("false");

    act(() => position?.click());
    expect(
      useProjectStore.getState().project.tracks.find((track) => track.id === "source")?.mixer
        .sends[0]?.preFader,
    ).toBe(true);
  });

  it("toggles the protected master soft clipper", () => {
    const softClipper = container.querySelector<HTMLButtonElement>(
      '[aria-label="마스터 소프트 클리퍼 켜짐"]',
    );
    expect(softClipper?.getAttribute("aria-pressed")).toBe("false");

    act(() => softClipper?.click());

    const master = useProjectStore
      .getState()
      .project.tracks.find((track) => track.type === "master");
    expect(master?.mixer.softClipperBypass).toBe(true);
  });

  it("resets a channel fader with a touch double-tap", () => {
    const fader = container.querySelector<HTMLElement>('[aria-label="Source 볼륨"]');
    if (!fader) throw new Error("Source fader was not rendered");

    act(() => {
      for (const pointerId of [1, 2]) {
        fader.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            pointerId,
            pointerType: "touch",
            clientX: 20,
            clientY: 20,
          }),
        );
        fader.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            button: 0,
            pointerId,
            pointerType: "touch",
            clientX: 20,
            clientY: 20,
          }),
        );
      }
    });

    expect(
      useProjectStore.getState().project.tracks.find((track) => track.id === "source")?.mixer
        .volumeDb,
    ).toBe(0);
  });

  it("locks the channel record-arm control while audio recording is active", () => {
    act(() => useRecordingStore.setState({ phase: "recording" }));
    const arm = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Source 녹음 대기"]',
    );

    expect(arm?.disabled).toBe(true);
    expect(arm?.title).toBe("녹음 중에는 녹음 대기 상태를 변경할 수 없습니다.");
    act(() => arm?.click());
    expect(
      useProjectStore.getState().project.tracks.find((track) => track.id === "source")?.mixer.armed,
    ).toBe(false);
  });
});
