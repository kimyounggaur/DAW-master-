import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  subscribeTrackLifecycle,
  syncTrackLifecycle,
  takeTrackLifecycleSnapshot,
  type TrackLifecycleDependencies,
  type TrackLifecycleSnapshot,
} from "@/audio/tracks/lifecycle";
import { useProjectStore } from "@/state/projectStore";
import { useHistoryStore } from "@/state/historyStore";
import { useLauncherStore } from "@/state/launcherStore";
import {
  configurePositionBus,
  subscribePositionDiscontinuity,
} from "@/audio/positionBus";
import {
  handlePlaybackDiscontinuity,
} from "@/audio/playbackLifecycle";
import {
  currentGeneration,
  currentGenerationReason,
} from "@/audio/playbackSession";
import { scheduleDedupe } from "@/audio/scheduleDedupe";
import { createManualClock } from "@/audio/clock";
import { makeProject } from "../helpers/makeProject";

function snapshot(
  projectLoadRevision: number,
  trackIds: readonly string[],
): TrackLifecycleSnapshot {
  return { projectLoadRevision, trackIds: new Set(trackIds) };
}

function dependencySpies(): TrackLifecycleDependencies {
  return {
    clearScheduledTrack: vi.fn(),
    panicTrack: vi.fn(),
    disposeInstrument: vi.fn(),
    disposeTrackDevices: vi.fn(),
    destroyTrackNode: vi.fn(),
    clearLauncherTrack: vi.fn(),
    clearLauncher: vi.fn(),
    resetProjectPosition: vi.fn(),
  };
}

describe("project and track audio lifecycle", () => {
  beforeEach(() => {
    scheduleDedupe.clear();
    useLauncherStore.getState().clear();
    useHistoryStore.getState().clear();
    useProjectStore.setState({
      project: makeProject({
        id: "same-project",
        tracks: [
          { id: "track-a", type: "audio" },
          { id: "track-b", type: "instrument" },
        ],
      }),
      projectLoadRevision: 0,
    });
  });

  it("cleans every audio owner exactly once when a track disappears", () => {
    const dependencies = dependencySpies();

    syncTrackLifecycle(
      snapshot(4, ["track-a", "track-b", "master"]),
      snapshot(4, ["track-b", "master"]),
      120,
      dependencies,
    );

    expect(dependencies.clearScheduledTrack).toHaveBeenCalledWith("track-a");
    expect(dependencies.panicTrack).toHaveBeenCalledWith("track-a");
    expect(dependencies.disposeInstrument).toHaveBeenCalledWith("track-a");
    expect(dependencies.disposeTrackDevices).toHaveBeenCalledWith("track-a");
    expect(dependencies.destroyTrackNode).toHaveBeenCalledWith("track-a");
    expect(dependencies.clearLauncherTrack).toHaveBeenCalledWith("track-a");
    expect(dependencies.clearLauncher).not.toHaveBeenCalled();
    expect(dependencies.resetProjectPosition).not.toHaveBeenCalled();

    for (const cleanup of [
      dependencies.clearScheduledTrack,
      dependencies.panicTrack,
      dependencies.disposeInstrument,
      dependencies.disposeTrackDevices,
      dependencies.destroyTrackNode,
      dependencies.clearLauncherTrack,
    ]) {
      expect(cleanup).toHaveBeenCalledTimes(1);
    }
  });

  it("treats a complete replacement as a boundary even when ids are reused", () => {
    const dependencies = dependencySpies();

    syncTrackLifecycle(
      snapshot(8, ["track-a", "master"]),
      snapshot(9, ["track-a", "master"]),
      137,
      dependencies,
    );

    expect(dependencies.disposeInstrument).toHaveBeenCalledTimes(2);
    expect(dependencies.disposeInstrument).toHaveBeenNthCalledWith(1, "track-a");
    expect(dependencies.disposeInstrument).toHaveBeenNthCalledWith(2, "master");
    expect(dependencies.clearLauncher).toHaveBeenCalledOnce();
    expect(dependencies.resetProjectPosition).toHaveBeenCalledOnce();
    expect(dependencies.resetProjectPosition).toHaveBeenCalledWith(137);
  });

  it("increments the replacement revision for same-id loads used by undo and redo", () => {
    const before = takeTrackLifecycleSnapshot(useProjectStore.getState());
    const replacement = structuredClone(useProjectStore.getState().project);
    replacement.meta.title = "Restored snapshot";

    useProjectStore.getState().loadProject(replacement);

    const after = takeTrackLifecycleSnapshot(useProjectStore.getState());
    expect(replacement.id).toBe("same-project");
    expect(after.projectLoadRevision).toBe(before.projectLoadRevision + 1);
  });

  it("routes undo and redo snapshots through distinct replacement boundaries", () => {
    const initialRevision = useProjectStore.getState().projectLoadRevision;
    useHistoryStore.getState().pushBefore("rename");
    useProjectStore.getState().setTitle("Edited title");

    expect(useHistoryStore.getState().undo()).toBe(true);
    expect(useProjectStore.getState().project.id).toBe("same-project");
    expect(useProjectStore.getState().projectLoadRevision).toBe(
      initialRevision + 1,
    );

    expect(useHistoryStore.getState().redo()).toBe(true);
    expect(useProjectStore.getState().project.id).toBe("same-project");
    expect(useProjectStore.getState().projectLoadRevision).toBe(
      initialRevision + 2,
    );
  });

  it("invalidates playback and launcher state on a same-id project load", () => {
    const clock = createManualClock(6);
    configurePositionBus(
      clock,
      120,
      { enabled: false, startBeat: 0, endBeat: 4 },
      true,
    );
    const resync = vi.fn();
    const stopDiscontinuities = subscribePositionDiscontinuity((event) => {
      handlePlaybackDiscontinuity(event, resync);
    });
    const stopTrackLifecycle = subscribeTrackLifecycle();
    const generationBefore = currentGeneration();
    const token = scheduleDedupe.reserve(
      {
        generation: generationBefore,
        source: "timeline",
        owner: "clip-a",
        event: 0,
        track: "track-a",
      },
      6,
    );
    expect(token).not.toBeNull();
    useLauncherStore.setState({
      active: {
        "track-a": {
          clipId: "clip-a",
          launchedAtBeat: 0,
          launchId: "launch-a",
        },
      },
      pending: {
        "track-a": {
          trackId: "track-a",
          clipId: "clip-a",
          launchAtBeat: 4,
          launchId: "launch-b",
        },
      },
    });

    const replacement = structuredClone(useProjectStore.getState().project);
    replacement.meta.bpm = 144;
    useProjectStore.getState().loadProject(replacement);

    expect(currentGeneration()).toBe(generationBefore + 1);
    expect(currentGenerationReason()).toBe("project-load");
    expect(scheduleDedupe.size).toBe(0);
    expect(useLauncherStore.getState().active).toEqual({});
    expect(useLauncherStore.getState().pending).toEqual({});
    expect(resync).toHaveBeenCalledOnce();
    expect(resync).toHaveBeenCalledWith(6, "project-load");

    stopTrackLifecycle();
    stopDiscontinuities();
  });
});
