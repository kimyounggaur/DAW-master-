import { afterEach, describe, expect, it, vi } from "vitest";
import { audioRecordingController, installRecordingLifecycle } from "@/audio/recording";
import { resyncPosition, seek } from "@/audio/positionBus";
import { useProjectStore } from "@/state/projectStore";
import { useRecordingStore } from "@/state/recordingStore";
import { useTransportStore } from "@/state/transportStore";
import { makeProject } from "../helpers/makeProject";

describe("audio recording application lifecycle", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("finalizes pause/stop once, cancels project replacement, and applies live monitoring", async () => {
    const activeSession = vi
      .spyOn(audioRecordingController, "activeSessionId", "get")
      .mockReturnValue("active-take");
    const stop = vi.spyOn(audioRecordingController, "stop").mockResolvedValue(null);
    const cancel = vi.spyOn(audioRecordingController, "cancel").mockResolvedValue();
    const updateMonitoring = vi
      .spyOn(audioRecordingController, "updateMonitoring")
      .mockImplementation(() => undefined);
    useTransportStore.setState({
      isPlaying: true,
      isRecording: true,
      lastCommand: "play",
      commandRevision: 0,
      playAnchor: null,
    });
    useProjectStore.getState().loadProject(makeProject({ id: "before" }));
    const cleanup = installRecordingLifecycle();

    useTransportStore.getState().pause();
    expect(stop).toHaveBeenCalledOnce();
    seek(0);
    expect(cancel).not.toHaveBeenCalled();
    useProjectStore.getState().loadProject(makeProject({ id: "after" }));
    expect(cancel).toHaveBeenCalledOnce();
    useRecordingStore
      .getState()
      .setMonitoring(!useRecordingStore.getState().preferences.monitoring);
    expect(updateMonitoring).toHaveBeenCalledOnce();

    activeSession.mockReturnValue(null);
    cleanup();
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels unsafe tempo, loop, seek, visibility, and external play discontinuities with reasons", () => {
    let sessionId: string | null = "tempo-take";
    const activeSession = vi
      .spyOn(audioRecordingController, "activeSessionId", "get")
      .mockImplementation(() => sessionId);
    vi.spyOn(audioRecordingController, "isAnchoringTransport", "get").mockReturnValue(false);
    const cancel = vi.spyOn(audioRecordingController, "cancel").mockResolvedValue();
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      lastCommand: "stop",
      commandRevision: 100,
      playAnchor: null,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
    });
    useProjectStore.getState().loadProject(makeProject({ id: "safety" }));
    const cleanup = installRecordingLifecycle();

    useProjectStore.getState().setBpm(121);
    expect(cancel).toHaveBeenLastCalledWith(expect.stringContaining("템포"));

    sessionId = "loop-take";
    useTransportStore.getState().toggleLoop();
    expect(cancel).toHaveBeenLastCalledWith(expect.stringContaining("루프"));

    sessionId = "seek-take";
    seek(3);
    expect(cancel).toHaveBeenLastCalledWith(expect.stringContaining("재생 위치"));

    sessionId = "visibility-take";
    resyncPosition();
    expect(cancel).toHaveBeenLastCalledWith(expect.stringContaining("가시성"));

    sessionId = "play-take";
    useTransportStore.getState().play();
    expect(cancel).toHaveBeenLastCalledWith(expect.stringContaining("재생"));
    expect(cancel).toHaveBeenCalledTimes(5);

    sessionId = null;
    activeSession.mockReturnValue(null);
    cleanup();
  });

  it("allows the controller-owned playAt transition at count-in completion", () => {
    const activeSession = vi
      .spyOn(audioRecordingController, "activeSessionId", "get")
      .mockReturnValue("owned-play");
    vi.spyOn(audioRecordingController, "isAnchoringTransport", "get").mockReturnValue(true);
    const cancel = vi.spyOn(audioRecordingController, "cancel").mockResolvedValue();
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      lastCommand: "stop",
      commandRevision: 200,
      playAnchor: null,
    });
    const cleanup = installRecordingLifecycle();

    useTransportStore.getState().playAt(10, 4);
    expect(cancel).not.toHaveBeenCalled();

    activeSession.mockReturnValue(null);
    cleanup();
  });
});
