import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLauncherController } from "@/audio/launcherController";
import { useLauncherStore } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { makeProject } from "../helpers/makeProject";

const mocks = vi.hoisted(() => ({
  resume: vi.fn(async () => undefined),
  init: vi.fn(async () => undefined),
  seek: vi.fn(),
  rawBeat: vi.fn(() => 2),
  resyncAhead: vi.fn(),
  invalidateNow: vi.fn(),
  invalidateLookahead: vi.fn(),
}));

vi.mock("@/audio/engine", () => ({
  engine: {
    isReady: true,
    currentTime: 1,
    resume: mocks.resume,
    init: mocks.init,
  },
}));

vi.mock("@/audio/positionBus", () => ({ seek: mocks.seek }));
vi.mock("@/audio/scheduler", () => ({
  getRawSchedulerBeat: mocks.rawBeat,
  resyncScheduleAhead: mocks.resyncAhead,
}));
vi.mock("@/audio/clipScheduler", () => ({
  invalidateLauncherPlayback: mocks.invalidateNow,
  invalidateLauncherLookahead: mocks.invalidateLookahead,
}));

function projectFixture() {
  const project = makeProject({
    bpm: 120,
    tracks: [
      {
        id: "drums",
        type: "drum",
        clips: [{ id: "clip-a", type: "pattern", lengthBeats: 4 }],
      },
      {
        id: "other",
        type: "drum",
        clips: [{ id: "clip-b", type: "pattern", lengthBeats: 4 }],
      },
    ],
  });
  for (const track of project.tracks) track.timelineClips = [];
  return project;
}

describe("launcher command controller", () => {
  let cleanup: (() => void) | null;

  beforeEach(() => {
    cleanup = null;
    vi.clearAllMocks();
    useLauncherStore.getState().clear();
    useProjectStore.setState({ project: projectFixture() });
    useTransportStore.setState({
      isPlaying: true,
      isRecording: false,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      metronomeOn: false,
    });
    cleanup = installLauncherController();
  });

  afterEach(() => {
    cleanup?.();
    useLauncherStore.getState().clear();
  });

  it("replaces pending lookahead from its boundary and leaves it pending", async () => {
    useLauncherStore.getState().setPending("drums", {
      trackId: "drums",
      clipId: "clip-a",
      launchAtBeat: 4,
      launchId: "obsolete",
    });

    useLauncherStore.getState().queueLaunch(
      [{ trackId: "drums", clipId: "clip-a" }],
      { immediate: false, beatsPerBar: 4 },
    );

    await vi.waitFor(() => {
      expect(mocks.invalidateLookahead).toHaveBeenCalledWith("drums", 2);
    });
    expect(mocks.invalidateNow).not.toHaveBeenCalled();
    expect(mocks.resyncAhead).toHaveBeenCalledWith(1);
    expect(useLauncherStore.getState().active.drums).toBeUndefined();
    expect(useLauncherStore.getState().pending.drums).toMatchObject({
      trackId: "drums",
      clipId: "clip-a",
      launchAtBeat: 4,
    });
  });

  it("applies immediate launch cleanup only to its target track", async () => {
    useLauncherStore.getState().queueLaunch(
      [{ trackId: "drums", clipId: "clip-a" }],
      { immediate: true, beatsPerBar: 4 },
    );

    await vi.waitFor(() => {
      expect(mocks.invalidateNow).toHaveBeenCalledWith(["drums"]);
    });
    expect(mocks.invalidateLookahead).not.toHaveBeenCalled();
    expect(useLauncherStore.getState().active.drums).toMatchObject({
      clipId: "clip-a",
      launchedAtBeat: 2,
    });
    expect(useLauncherStore.getState().active.other).toBeUndefined();
  });

  it("stops only the requested launcher tracks without stopping transport", async () => {
    useLauncherStore.getState().setActive("drums", {
      clipId: "clip-a",
      launchedAtBeat: 0,
      launchId: "active-a",
    });
    useLauncherStore.getState().setActive("other", {
      clipId: "clip-b",
      launchedAtBeat: 0,
      launchId: "active-b",
    });

    useLauncherStore.getState().queueStopAll(["drums"]);

    await vi.waitFor(() => {
      expect(mocks.invalidateNow).toHaveBeenCalledWith(["drums"]);
    });
    expect(useLauncherStore.getState().active.drums).toBeNull();
    expect(useLauncherStore.getState().active.other?.clipId).toBe("clip-b");
    expect(useTransportStore.getState().isPlaying).toBe(true);
  });

  it("starts a stopped transport through the store command path", async () => {
    useTransportStore.setState({ isPlaying: false });
    useLauncherStore.getState().queueLaunch(
      [{ trackId: "drums", clipId: "clip-a" }],
      { immediate: false, beatsPerBar: 4 },
    );

    await vi.waitFor(() => {
      expect(mocks.seek).toHaveBeenCalledWith(0);
    });
    expect(useLauncherStore.getState().active.drums).toMatchObject({
      clipId: "clip-a",
      launchedAtBeat: 0,
    });
    expect(useTransportStore.getState().isPlaying).toBe(true);
  });
});
