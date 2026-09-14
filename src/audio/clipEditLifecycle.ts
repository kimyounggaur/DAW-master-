import type { AudioClip } from "@/model/clip";
import type { ProjectState } from "@/state/projectStore";
import { useProjectStore } from "@/state/projectStore";
import { engine } from "./engine";
import { scheduleDedupe } from "./scheduleDedupe";
import { resyncScheduleAhead } from "./scheduler";
import { panicClip } from "./voiceManager";

type AudioClipPlaybackState = Pick<
  AudioClip,
  | "trackId"
  | "startBeat"
  | "lengthBeats"
  | "sampleId"
  | "offsetBeats"
  | "gainDb"
  | "fadeInBeats"
  | "fadeOutBeats"
  | "pitchSemitones"
>;

export interface AudioClipEditSnapshot {
  readonly projectLoadRevision: number;
  readonly clips: ReadonlyMap<string, Readonly<AudioClipPlaybackState>>;
}

export interface AudioClipEditDependencies {
  readonly clearScheduledClip: (clipId: string) => unknown;
  readonly panicClip: (clipId: string) => unknown;
  readonly resync: (ctxTime: number) => void;
  readonly now: () => number;
}

const defaultDependencies: AudioClipEditDependencies = {
  clearScheduledClip: (clipId) => scheduleDedupe.clearClip(clipId),
  panicClip,
  resync: resyncScheduleAhead,
  now: () => engine.currentTime,
};

function capturePlaybackState(
  clip: Readonly<AudioClip>,
): AudioClipPlaybackState {
  return {
    trackId: clip.trackId,
    startBeat: clip.startBeat,
    lengthBeats: clip.lengthBeats,
    sampleId: clip.sampleId,
    offsetBeats: clip.offsetBeats,
    gainDb: clip.gainDb,
    fadeInBeats: clip.fadeInBeats,
    fadeOutBeats: clip.fadeOutBeats,
    pitchSemitones: clip.pitchSemitones,
  };
}

function playbackStateMatches(
  left: Readonly<AudioClipPlaybackState> | undefined,
  right: Readonly<AudioClipPlaybackState> | undefined,
): boolean {
  if (!left || !right) return left === right;
  return (
    left.trackId === right.trackId &&
    left.startBeat === right.startBeat &&
    left.lengthBeats === right.lengthBeats &&
    left.sampleId === right.sampleId &&
    left.offsetBeats === right.offsetBeats &&
    left.gainDb === right.gainDb &&
    left.fadeInBeats === right.fadeInBeats &&
    left.fadeOutBeats === right.fadeOutBeats &&
    left.pitchSemitones === right.pitchSemitones
  );
}

export function takeAudioClipEditSnapshot(
  state: Pick<ProjectState, "project" | "projectLoadRevision">,
): AudioClipEditSnapshot {
  const clips = new Map<string, Readonly<AudioClipPlaybackState>>();
  for (const clip of Object.values(state.project.clips)) {
    if (clip.type === "audio") clips.set(clip.id, capturePlaybackState(clip));
  }
  return { projectLoadRevision: state.projectLoadRevision, clips };
}

/**
 * Return only clips whose audible scheduling data changed. Display-only edits
 * such as name changes deliberately do not disturb live audio.
 */
export function findChangedAudioClipIds(
  previous: Readonly<AudioClipEditSnapshot>,
  next: Readonly<AudioClipEditSnapshot>,
): string[] {
  if (previous.projectLoadRevision !== next.projectLoadRevision) return [];

  const clipIds = new Set([...previous.clips.keys(), ...next.clips.keys()]);
  return [...clipIds].filter(
    (clipId) =>
      !playbackStateMatches(previous.clips.get(clipId), next.clips.get(clipId)),
  );
}

/** Invalidate edited clip occurrences, fade their voices, then refill lookahead. */
export function syncAudioClipEdits(
  previous: Readonly<AudioClipEditSnapshot>,
  next: Readonly<AudioClipEditSnapshot>,
  dependencies: AudioClipEditDependencies = defaultDependencies,
): string[] {
  const changedClipIds = findChangedAudioClipIds(previous, next);
  if (changedClipIds.length === 0) return changedClipIds;

  for (const clipId of changedClipIds) {
    dependencies.clearScheduledClip(clipId);
    dependencies.panicClip(clipId);
  }
  dependencies.resync(dependencies.now());
  return changedClipIds;
}

let installedCleanup: (() => void) | null = null;

/** Install the clip-edit resource boundary outside the React UI layer. */
export function subscribeAudioClipEditLifecycle(
  dependencies: AudioClipEditDependencies = defaultDependencies,
): () => void {
  installedCleanup?.();
  let previous = takeAudioClipEditSnapshot(useProjectStore.getState());

  const unsubscribe = useProjectStore.subscribe((state) => {
    const next = takeAudioClipEditSnapshot(state);
    syncAudioClipEdits(previous, next, dependencies);
    previous = next;
  });

  const cleanup = (): void => {
    unsubscribe();
    if (installedCleanup === cleanup) installedCleanup = null;
  };
  installedCleanup = cleanup;
  return cleanup;
}
