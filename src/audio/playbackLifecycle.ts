import {
  bumpGeneration,
  type PlaybackGenerationReason,
} from "./playbackSession";
import { useLauncherStore } from "@/state/launcherStore";
import type {
  PositionDiscontinuity,
  PositionDiscontinuityEvent,
} from "./positionBus";
import { scheduleDedupe } from "./scheduleDedupe";
import { panic } from "./voiceManager";

export type ScheduleResync = (
  ctxTime: number,
  reason: PositionDiscontinuity,
) => void;

interface CommandDiscontinuityPolicy {
  readonly generationReason: PlaybackGenerationReason;
  readonly panicVoices: boolean;
  readonly launcherState: "clear" | "rebase";
}

const DISCONTINUITY_POLICIES: Readonly<
  Record<Exclude<PositionDiscontinuity, "visibility">, CommandDiscontinuityPolicy>
> = {
  play: {
    generationReason: "play",
    panicVoices: false,
    launcherState: "rebase",
  },
  pause: {
    generationReason: "pause",
    panicVoices: true,
    launcherState: "rebase",
  },
  stop: {
    generationReason: "stop",
    panicVoices: true,
    launcherState: "clear",
  },
  seek: {
    generationReason: "seek",
    panicVoices: true,
    launcherState: "rebase",
  },
  bpm: {
    generationReason: "tempo-change",
    panicVoices: true,
    launcherState: "rebase",
  },
  loop: {
    generationReason: "loop-change",
    panicVoices: true,
    launcherState: "rebase",
  },
  "project-load": {
    generationReason: "project-load",
    panicVoices: true,
    launcherState: "clear",
  },
};

/**
 * Apply every command-driven playback discontinuity through one cleanup policy.
 * Natural loop wraps deliberately do not use this path because they must not
 * clear reservations or stop voices that belong to the preceding segment.
 */
export function handlePlaybackDiscontinuity(
  event: Readonly<PositionDiscontinuityEvent>,
  resync: ScheduleResync,
): void {
  if (event.reason === "visibility") {
    resync(event.ctxTime, event.reason);
    return;
  }

  const policy = DISCONTINUITY_POLICIES[event.reason];
  bumpGeneration(policy.generationReason);
  scheduleDedupe.clear();
  if (policy.panicVoices) panic();
  const launcher = useLauncherStore.getState();
  if (policy.launcherState === "clear") launcher.clear();
  else launcher.rebaseActive(event.beat);
  resync(event.ctxTime, event.reason);
}

/** Start the namespace for the segment immediately after a natural loop wrap. */
export function handleLoopWrap(): number {
  return bumpGeneration("loop-wrap");
}

/** Invalidate async work and fade every managed voice during application teardown. */
export function cleanupPlayback(): void {
  scheduleDedupe.clear();
  panic();
}
