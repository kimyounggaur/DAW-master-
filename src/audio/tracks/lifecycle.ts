import type { ProjectState } from "@/state/projectStore";
import { useProjectStore } from "@/state/projectStore";
import { useLauncherStore } from "@/state/launcherStore";
import { setPositionProjectLoaded } from "../positionBus";
import { scheduleDedupe } from "../scheduleDedupe";
import { panicTrack } from "../voiceManager";
import { disposeInstrument } from "../instruments/hosting";
import { disposeTrackDevices } from "../devices/chain";
import { destroyTrackNode } from "./trackGraph";

type Cleanup = () => void;

export interface TrackLifecycleSnapshot {
  readonly projectLoadRevision: number;
  readonly trackIds: ReadonlySet<string>;
}

export interface TrackLifecycleDependencies {
  readonly clearScheduledTrack: (trackId: string) => unknown;
  readonly panicTrack: (trackId: string) => unknown;
  readonly disposeInstrument: (trackId: string) => void;
  readonly disposeTrackDevices: (trackId: string) => void;
  readonly destroyTrackNode: (trackId: string) => void;
  readonly clearLauncherTrack: (trackId: string) => void;
  readonly clearLauncher: () => void;
  readonly resetProjectPosition: (bpm: number) => void;
}

const defaultDependencies: TrackLifecycleDependencies = {
  clearScheduledTrack: (trackId) => scheduleDedupe.clearTrack(trackId),
  panicTrack,
  disposeInstrument,
  disposeTrackDevices,
  destroyTrackNode,
  clearLauncherTrack: (trackId) => {
    useLauncherStore.getState().clearTrack(trackId);
  },
  clearLauncher: () => useLauncherStore.getState().clear(),
  resetProjectPosition: setPositionProjectLoaded,
};

export function takeTrackLifecycleSnapshot(
  state: Pick<ProjectState, "project" | "projectLoadRevision">,
): TrackLifecycleSnapshot {
  return {
    projectLoadRevision: state.projectLoadRevision,
    trackIds: new Set(state.project.tracks.map((track) => track.id)),
  };
}

function cleanupTrack(
  trackId: string,
  dependencies: TrackLifecycleDependencies,
): void {
  // Reservations and voices must be invalidated before their destination graph
  // is disconnected. Each operation is deliberately idempotent.
  dependencies.clearScheduledTrack(trackId);
  dependencies.panicTrack(trackId);
  dependencies.disposeInstrument(trackId);
  dependencies.disposeTrackDevices(trackId);
  dependencies.destroyTrackNode(trackId);
  dependencies.clearLauncherTrack(trackId);
}

/**
 * Reconcile audio resources after a project-store update.
 *
 * Ordinary edits clean only removed tracks. A complete project replacement is
 * a stronger boundary: resources for every track in the previous project are
 * discarded, launcher state is reset, and the position bus emits the single
 * project-load discontinuity that invalidates the playback generation.
 */
export function syncTrackLifecycle(
  previous: TrackLifecycleSnapshot,
  next: TrackLifecycleSnapshot,
  nextBpm: number,
  dependencies: TrackLifecycleDependencies = defaultDependencies,
): void {
  const projectWasReplaced =
    next.projectLoadRevision !== previous.projectLoadRevision;
  const idsToCleanup = projectWasReplaced
    ? previous.trackIds
    : new Set(
        [...previous.trackIds].filter((trackId) => !next.trackIds.has(trackId)),
      );

  for (const trackId of idsToCleanup) cleanupTrack(trackId, dependencies);

  if (!projectWasReplaced) return;
  dependencies.clearLauncher();
  dependencies.resetProjectPosition(nextBpm);
}

/** Install the project/track resource boundary outside the React UI layer. */
export function subscribeTrackLifecycle(
  dependencies: TrackLifecycleDependencies = defaultDependencies,
): Cleanup {
  let previous = takeTrackLifecycleSnapshot(useProjectStore.getState());

  return useProjectStore.subscribe((state) => {
    const next = takeTrackLifecycleSnapshot(state);
    syncTrackLifecycle(previous, next, state.project.meta.bpm, dependencies);
    previous = next;
  });
}
