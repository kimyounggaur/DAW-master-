import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "@/state/projectStore";
import { resetRecordingRuntime, useRecordingStore } from "@/state/recordingStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore } from "@/state/uiStore";
import { TopBar } from "@/ui/layout/TopBar";
import { makeProject, type TestTrackSpec } from "../helpers/makeProject";

const mocks = vi.hoisted(() => ({
  init: vi.fn(async () => undefined),
  cancelRecording: vi.fn(async () => undefined),
  startAudioRecording: vi.fn(async () => "take-1"),
  stopRecording: vi.fn(async () => null),
}));

vi.mock("@/audio/engine", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/audio/engine")>();
  return { ...original, engine: { ...original.engine, init: mocks.init } };
});

vi.mock("@/audio/recording", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/audio/recording")>();
  return {
    ...original,
    cancelRecording: mocks.cancelRecording,
    startAudioRecording: mocks.startAudioRecording,
    stopRecording: mocks.stopRecording,
  };
});

describe("TopBar recording control", () => {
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
    mocks.init.mockClear();
    mocks.cancelRecording.mockClear();
    mocks.startAudioRecording.mockClear();
    mocks.stopRecording.mockClear();
    resetRecordingRuntime();
    useRecordingStore.setState({
      capability: { supported: true, code: "supported", reason: null },
    });
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      lastCommand: "stop",
      commandRevision: 0,
      playAnchor: null,
    });
    useUiStore.setState({ selectedTrackId: null });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  function renderProject(tracks: TestTrackSpec[]): HTMLButtonElement {
    useProjectStore.getState().loadProject(makeProject({ tracks }));
    act(() => root.render(<TopBar />));
    const recordButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.querySelector("circle") !== null,
    );
    if (!recordButton) throw new Error("record button was not rendered");
    return recordButton;
  }

  it("is explicitly disabled until a recordable track is armed", () => {
    const button = renderProject([
      { id: "master", type: "master", clips: [] },
      { id: "audio", type: "audio", mixer: { armed: false }, clips: [] },
    ]);

    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-label")).toContain("대기 상태");
  });

  it("starts the selected armed audio track", async () => {
    useUiStore.setState({ selectedTrackId: "audio-b" });
    const button = renderProject([
      { id: "master", type: "master", clips: [] },
      { id: "audio-a", type: "audio", mixer: { armed: true }, clips: [] },
      { id: "audio-b", type: "audio", mixer: { armed: true }, clips: [] },
    ]);

    await act(async () => button.click());

    expect(mocks.startAudioRecording).toHaveBeenCalledWith({ trackId: "audio-b" });
    expect(mocks.init).not.toHaveBeenCalled();
  });

  it("records armed instrument tracks when no audio take is available", async () => {
    const button = renderProject([
      { id: "master", type: "master", clips: [] },
      { id: "instrument", type: "instrument", mixer: { armed: true }, clips: [] },
    ]);

    await act(async () => button.click());

    expect(mocks.init).toHaveBeenCalledOnce();
    expect(useTransportStore.getState()).toMatchObject({
      isPlaying: true,
      isRecording: true,
    });
  });

  it("stops the active audio recording and disables itself while finalizing", async () => {
    const button = renderProject([
      { id: "master", type: "master", clips: [] },
      { id: "audio", type: "audio", mixer: { armed: true }, clips: [] },
    ]);
    act(() => {
      useTransportStore.getState().setRecording(true);
      useRecordingStore.setState({ phase: "recording" });
    });

    await act(async () => button.click());
    expect(mocks.stopRecording).toHaveBeenCalledOnce();

    act(() => useRecordingStore.setState({ phase: "finalizing" }));
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
  });

  it("cancels an audio take while permission or count-in setup is active", async () => {
    const button = renderProject([
      { id: "master", type: "master", clips: [] },
      { id: "audio", type: "audio", mixer: { armed: true }, clips: [] },
    ]);
    act(() => useRecordingStore.setState({ phase: "countIn" }));

    expect(button.getAttribute("aria-pressed")).toBe("true");
    await act(async () => button.click());

    expect(mocks.cancelRecording).toHaveBeenCalledOnce();
    expect(mocks.startAudioRecording).not.toHaveBeenCalled();
  });

  it("locks play while an audio take is requesting permission or counting in", () => {
    renderProject([
      { id: "master", type: "master", clips: [] },
      { id: "audio", type: "audio", mixer: { armed: true }, clips: [] },
    ]);
    const playButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.getAttribute("aria-label") === "재생",
    );
    expect(playButton).toBeDefined();

    act(() => useRecordingStore.setState({ phase: "requesting" }));
    expect(playButton?.disabled).toBe(true);

    act(() => useRecordingStore.setState({ phase: "countIn" }));
    expect(playButton?.disabled).toBe(true);
  });
});
