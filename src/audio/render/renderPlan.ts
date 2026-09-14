import type { Project } from "@/model/project";
import { beatsToSeconds } from "@/model/time";

export type BounceRangeMode = "whole" | "loop" | "selection";

export interface BounceRangeRequest {
  mode: BounceRangeMode;
  loop?: { startBeat: number; endBeat: number };
  selectedClipIds?: readonly string[];
}

export interface BounceRange {
  startBeat: number;
  endBeat: number;
}

export interface RenderPlanOptions {
  range?: BounceRangeRequest;
  /** Manual tail in seconds. Automatic device tail remains the lower bound. */
  tailSeconds?: number | null;
}

export interface RenderPlan extends BounceRange {
  tailSeconds: number;
  durationSeconds: number;
}

function finiteNonNegative(value: number, fallback = 0): number {
  return Number.isFinite(value) ? Math.max(0, value) : fallback;
}

export function resolveBounceRange(
  project: Project,
  request: BounceRangeRequest,
): BounceRange {
  const bars = finiteNonNegative(project.arrangement.lengthBars);
  const beatsPerBar = finiteNonNegative(project.meta.timeSig[0]);
  const whole: BounceRange = {
    startBeat: 0,
    endBeat: bars * beatsPerBar,
  };

  if (request.mode === "loop") {
    const requestedStart = request.loop?.startBeat;
    const requestedEnd = request.loop?.endBeat;
    const startBeat = Math.min(
      whole.endBeat,
      finiteNonNegative(requestedStart ?? whole.startBeat),
    );
    const endBeat = Math.min(
      whole.endBeat,
      finiteNonNegative(requestedEnd ?? whole.endBeat),
    );
    return endBeat > startBeat ? { startBeat, endBeat } : whole;
  }

  if (request.mode === "selection") {
    let firstBeat = Number.POSITIVE_INFINITY;
    let lastBeat = Number.NEGATIVE_INFINITY;
    for (const id of request.selectedClipIds ?? []) {
      const clip = project.clips[id];
      if (!clip || !Number.isFinite(clip.startBeat) || !Number.isFinite(clip.lengthBeats)) {
        continue;
      }
      const startBeat = Math.max(0, clip.startBeat);
      const endBeat = Math.max(0, clip.startBeat + Math.max(0, clip.lengthBeats));
      if (endBeat <= startBeat) continue;
      firstBeat = Math.min(firstBeat, startBeat);
      lastBeat = Math.max(lastBeat, endBeat);
    }
    if (Number.isFinite(firstBeat) && Number.isFinite(lastBeat) && lastBeat > firstBeat) {
      return { startBeat: firstBeat, endBeat: lastBeat };
    }
    return whole;
  }

  return whole;
}

export function estimateAutomaticTailSeconds(project: Project): number {
  let reverbSeconds = 0;
  let releaseSeconds = 0;

  for (const track of project.tracks) {
    for (const device of track.devices) {
      if (!device.bypass && device.kind === "reverb") {
        reverbSeconds = Math.max(
          reverbSeconds,
          finiteNonNegative(device.params.size ?? 1, 1),
        );
      }
    }
    if (track.instrument && !track.instrument.bypass) {
      releaseSeconds = Math.max(
        releaseSeconds,
        finiteNonNegative(track.instrument.params.release ?? 0.3, 0.3),
      );
    }
  }

  return Math.min(10, Math.max(0, reverbSeconds + releaseSeconds));
}

export function resolveTailSeconds(
  project: Project,
  userTailSeconds?: number | null,
): number {
  const automatic = estimateAutomaticTailSeconds(project);
  const requested = typeof userTailSeconds === "number" && Number.isFinite(userTailSeconds)
    ? Math.max(0, userTailSeconds)
    : 0;
  return Math.min(10, Math.max(automatic, requested));
}

/** Resolve the shared range and tail contract used by offline rendering and UI. */
export function resolveRenderPlan(
  project: Project,
  options: RenderPlanOptions = {},
): RenderPlan {
  if (!Number.isFinite(project.meta.bpm) || project.meta.bpm <= 0) {
    throw new Error("Project BPM must be a positive number.");
  }
  const range = resolveBounceRange(
    project,
    options.range ?? { mode: "whole" },
  );
  const tailSeconds = resolveTailSeconds(project, options.tailSeconds);
  return {
    ...range,
    tailSeconds,
    durationSeconds:
      beatsToSeconds(range.endBeat - range.startBeat, project.meta.bpm) + tailSeconds,
  };
}
