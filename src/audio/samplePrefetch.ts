import type { Project } from "@/model/project";
import type { LauncherState } from "@/state/launcherStore";
import { useLauncherStore } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { getDecodedSample } from "@/storage/opfs";
import {
  getPositionBeats,
  subscribePositionDiscontinuity,
} from "./positionBus";
import type { TimelineLoop } from "./timeline";

const PREFETCH_BARS = 8;
const RANGE_EPSILON = 1e-9;

type LauncherSamples = Pick<LauncherState, "active" | "pending">;

interface BeatRange {
  readonly start: number;
  readonly end: number;
}

export interface SamplePrefetchSnapshot {
  readonly project: Project;
  readonly positionBeat: number;
  readonly loop: TimelineLoop;
  readonly launcher: LauncherSamples;
}

function safePosition(beat: number): number {
  return Number.isFinite(beat) ? Math.max(0, beat) : 0;
}

function beatsPerBar(project: Project): number {
  const [numerator, denominator] = project.meta.timeSig;
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    numerator <= 0 ||
    denominator <= 0
  ) {
    return 4;
  }
  return numerator * 4 / denominator;
}

function hasValidLoop(loop: TimelineLoop): boolean {
  return (
    loop.enabled &&
    Number.isFinite(loop.startBeat) &&
    Number.isFinite(loop.endBeat) &&
    loop.startBeat >= 0 &&
    loop.endBeat > loop.startBeat
  );
}

function addRange(ranges: BeatRange[], start: number, end: number): void {
  if (end > start + RANGE_EPSILON) ranges.push({ start, end });
}

/**
 * Resolve the project-beat ranges heard over a future transport horizon.
 * Once a complete loop iteration is covered, further iterations cannot add a
 * new sample id, so the range list remains bounded even for very short loops.
 */
function upcomingBeatRanges(
  positionBeat: number,
  horizonBeats: number,
  loop: TimelineLoop,
): BeatRange[] {
  const position = safePosition(positionBeat);
  if (!Number.isFinite(horizonBeats) || horizonBeats <= 0) return [];
  if (!hasValidLoop(loop)) {
    return [{ start: position, end: position + horizonBeats }];
  }

  const ranges: BeatRange[] = [];
  const loopLength = loop.endBeat - loop.startBeat;
  let remaining = horizonBeats;
  let cursor = position;

  // Playback before the first loop boundary follows the arrangement directly.
  if (cursor < loop.endBeat) {
    const untilBoundary = Math.min(remaining, loop.endBeat - cursor);
    addRange(ranges, cursor, cursor + untilBoundary);
    remaining -= untilBoundary;
    if (remaining <= RANGE_EPSILON) return ranges;
    cursor = loop.startBeat;
  } else {
    const loopOffset = (cursor - loop.endBeat) % loopLength;
    cursor = loop.startBeat + loopOffset;
  }

  const untilLoopEnd = Math.min(remaining, loop.endBeat - cursor);
  addRange(ranges, cursor, cursor + untilLoopEnd);
  remaining -= untilLoopEnd;
  if (remaining <= RANGE_EPSILON) return ranges;

  if (remaining >= loopLength - RANGE_EPSILON) {
    addRange(ranges, loop.startBeat, loop.endBeat);
    return ranges;
  }

  addRange(ranges, loop.startBeat, loop.startBeat + remaining);
  return ranges;
}

function overlapsRange(
  startBeat: number,
  lengthBeats: number,
  range: BeatRange,
): boolean {
  if (
    !Number.isFinite(startBeat) ||
    !Number.isFinite(lengthBeats) ||
    lengthBeats <= 0
  ) {
    return false;
  }
  return startBeat < range.end && startBeat + lengthBeats > range.start;
}

function addAudioClipSample(
  sampleIds: Set<string>,
  project: Project,
  clipId: string | null | undefined,
): void {
  if (!clipId) return;
  const clip = project.clips[clipId];
  if (clip?.type === "audio" && clip.sampleId) sampleIds.add(clip.sampleId);
}

/** Collect every distinct audio sample that can be heard in the next 8 bars. */
export function collectUpcomingSampleIds(
  snapshot: Readonly<SamplePrefetchSnapshot>,
): string[] {
  const { project, launcher } = snapshot;
  const horizonBeats = PREFETCH_BARS * beatsPerBar(project);
  const ranges = upcomingBeatRanges(
    snapshot.positionBeat,
    horizonBeats,
    snapshot.loop,
  );
  const sampleIds = new Set<string>();

  for (const track of project.tracks) {
    for (const clipId of track.timelineClips) {
      const clip = project.clips[clipId];
      if (
        clip?.type === "audio" &&
        clip.sampleId &&
        ranges.some((range) =>
          overlapsRange(clip.startBeat, clip.lengthBeats, range),
        )
      ) {
        sampleIds.add(clip.sampleId);
      }
    }
  }

  for (const launch of Object.values(launcher.active)) {
    addAudioClipSample(sampleIds, project, launch?.clipId);
  }
  for (const launch of Object.values(launcher.pending)) {
    addAudioClipSample(sampleIds, project, launch?.clipId);
  }

  return [...sampleIds];
}

export function takeSamplePrefetchSnapshot(): SamplePrefetchSnapshot {
  const project = useProjectStore.getState().project;
  const launcher = useLauncherStore.getState();
  return {
    project,
    positionBeat: getPositionBeats(),
    loop: { ...useTransportStore.getState().loop },
    launcher: {
      active: launcher.active,
      pending: launcher.pending,
    },
  };
}

/** Warm upcoming samples without allowing one missing/corrupt file to reject. */
export async function prefetchUpcomingSamples(): Promise<void> {
  const ids = collectUpcomingSampleIds(takeSamplePrefetchSnapshot());
  await Promise.allSettled(ids.map((sampleId) => getDecodedSample(sampleId)));
}

let installedCleanup: (() => void) | null = null;

/**
 * Install audio-layer transition listeners. Multiple synchronous state changes
 * are coalesced into one snapshot, while opfs additionally deduplicates work by
 * sample id across separate transitions.
 */
export function installSamplePrefetch(): () => void {
  installedCleanup?.();

  let active = true;
  let queued = false;
  let projectRevision = useProjectStore.getState().projectLoadRevision;

  const requestPrefetch = (): void => {
    if (!active || queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (active) void prefetchUpcomingSamples();
    });
  };

  const unsubscribePosition = subscribePositionDiscontinuity((event) => {
    if (
      event.reason === "play" ||
      event.reason === "seek" ||
      event.reason === "loop" ||
      event.reason === "project-load"
    ) {
      requestPrefetch();
    }
  });
  const unsubscribeProject = useProjectStore.subscribe((state) => {
    if (state.projectLoadRevision === projectRevision) return;
    projectRevision = state.projectLoadRevision;
    requestPrefetch();
  });
  const unsubscribeLauncher = useLauncherStore.subscribe((state, previous) => {
    if (
      state.active !== previous.active ||
      state.pending !== previous.pending ||
      state.commandSequence !== previous.commandSequence
    ) {
      requestPrefetch();
    }
  });

  if (useTransportStore.getState().isPlaying) requestPrefetch();

  const cleanup = (): void => {
    if (!active) return;
    active = false;
    unsubscribePosition();
    unsubscribeProject();
    unsubscribeLauncher();
    if (installedCleanup === cleanup) installedCleanup = null;
  };
  installedCleanup = cleanup;
  return cleanup;
}
