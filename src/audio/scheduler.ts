import { useTransportStore } from "@/state/transportStore";
import { secondsToBeats, beatsToSeconds } from "@/model/time";
import { createEngineClock, type AudioClock } from "./clock";
import { LOOKAHEAD_INTERVAL_MS, SCHEDULE_AHEAD_S } from "./config";
import { getTimelineAnchor, type TimelineAnchor, type TimelineLoop } from "./timeline";
import { currentGeneration } from "./playbackSession";
import { scheduleDedupe } from "./scheduleDedupe";
import { collectFinished } from "./voiceManager";
import { handleLoopWrap } from "./playbackLifecycle";
import type { PositionDiscontinuity } from "./positionBus";

export interface ScheduleEvent {
  /** ctx time when event should fire */
  when: number;
  /** beat position at the time of event */
  beat: number;
}

export interface ScheduleSegmentContext {
  /** Playback namespace captured before this segment is delivered. */
  readonly generation: number;
  /** Monotonic identity shared by every producer called for this segment. */
  readonly segmentOccurrence: number;
  /** Stable loop occurrence until the next natural wrap or command resync. */
  readonly loopCycle: number;
  /** Unfolded timeline beat at the start of this segment. */
  readonly rawFromBeat: number;
  /** Unfolded timeline beat at the end of this segment. */
  readonly rawToBeat: number;
  /** Add this value to a presented beat to obtain its unfolded beat. */
  readonly rawBeatOffset: number;
}

export type EventProducer = (
  /** start beat (inclusive) */
  fromBeat: number,
  /** end beat (exclusive) */
  toBeat: number,
  /** translate beat → ctx time */
  beatToCtxTime: (beat: number) => number,
  /** immutable identity for dedupe and asynchronous producer work */
  context: Readonly<ScheduleSegmentContext>,
) => void;

const engineClock = createEngineClock();
let activeClock: AudioClock = engineClock;
let cancelTimer: (() => void) | null = null;
let lastScheduledCtx = 0;
let producers: Set<EventProducer> = new Set();
let nextSegmentOccurrence = 1;
let rawTimelineAnchor: Readonly<TimelineAnchor> = getTimelineAnchor();
let highestAllocatedLoopCycle = 0;
let loopCycleGenerations = new Map<number, number>([
  [0, currentGeneration()],
]);

function beatAtSnapshot(ctxTime: number, snapshot: Readonly<TimelineAnchor>): number {
  return snapshot.beat + secondsToBeats(ctxTime - snapshot.ctxTime, snapshot.bpm);
}

function captureRawTimelineAnchor(): void {
  rawTimelineAnchor = getTimelineAnchor();
}

function emitSegment(
  fromBeat: number,
  toBeat: number,
  rawFromBeat: number,
  rawToBeat: number,
  rawBeatOffset: number,
  segmentLoopCycle: number,
  snapshot: Readonly<TimelineAnchor>,
): void {
  if (toBeat <= fromBeat) return;

  const anchorCtxTime = snapshot.ctxTime;
  const anchorBeat = snapshot.beat;
  const bpm = snapshot.bpm;
  const immutableRawBeatOffset = rawBeatOffset;
  const beatToCtxTime = (beat: number): number =>
    anchorCtxTime +
    beatsToSeconds(beat + immutableRawBeatOffset - anchorBeat, bpm);

  const generation = generationForLoopCycle(segmentLoopCycle);
  const context = Object.freeze({
    generation,
    segmentOccurrence: nextSegmentOccurrence,
    loopCycle: segmentLoopCycle,
    rawFromBeat,
    rawToBeat,
    rawBeatOffset,
  });
  nextSegmentOccurrence += 1;

  for (const producer of producers) {
    producer(fromBeat, toBeat, beatToCtxTime, context);
  }
}

function generationForLoopCycle(cycle: number): number {
  const existing = loopCycleGenerations.get(cycle);
  if (existing !== undefined) return existing;

  while (highestAllocatedLoopCycle < cycle) {
    highestAllocatedLoopCycle += 1;
    loopCycleGenerations.set(highestAllocatedLoopCycle, handleLoopWrap());
  }

  const generation = loopCycleGenerations.get(cycle);
  if (generation === undefined) {
    throw new Error(`missing generation for loop cycle ${cycle}`);
  }
  return generation;
}

function resetLoopTracking(): void {
  highestAllocatedLoopCycle = 0;
  loopCycleGenerations = new Map([[0, currentGeneration()]]);
}

function hasValidLoop(loop: TimelineLoop): boolean {
  return (
    loop.enabled &&
    Number.isFinite(loop.startBeat) &&
    Number.isFinite(loop.endBeat) &&
    loop.endBeat > loop.startBeat
  );
}

function scheduleContextWindow(
  fromCtx: number,
  toCtx: number,
  loop: TimelineLoop,
  snapshot: Readonly<TimelineAnchor>,
): void {
  let rawFromBeat = beatAtSnapshot(fromCtx, snapshot);
  const rawToBeat = beatAtSnapshot(toCtx, snapshot);
  if (rawToBeat <= rawFromBeat) return;

  if (!hasValidLoop(loop)) {
    emitSegment(
      rawFromBeat,
      rawToBeat,
      rawFromBeat,
      rawToBeat,
      0,
      0,
      snapshot,
    );
    return;
  }

  const loopLength = loop.endBeat - loop.startBeat;

  while (rawFromBeat < rawToBeat) {
    if (rawFromBeat < loop.endBeat) {
      const rawSegmentEnd = Math.min(rawToBeat, loop.endBeat);
      emitSegment(
        rawFromBeat,
        rawSegmentEnd,
        rawFromBeat,
        rawSegmentEnd,
        0,
        0,
        snapshot,
      );
      rawFromBeat = rawSegmentEnd;
      continue;
    }

    const cycleIndex = Math.floor((rawFromBeat - loop.endBeat) / loopLength);
    const cycleRawStart = loop.endBeat + cycleIndex * loopLength;
    const cycleRawEnd = cycleRawStart + loopLength;
    if (cycleRawEnd <= rawFromBeat) return;
    const rawSegmentEnd = Math.min(rawToBeat, cycleRawEnd);
    const fromBeat = loop.startBeat + (rawFromBeat - cycleRawStart);
    const toBeat =
      rawSegmentEnd === cycleRawEnd
        ? loop.endBeat
        : loop.startBeat + (rawSegmentEnd - cycleRawStart);
    const rawBeatOffset = cycleRawStart - loop.startBeat;

    emitSegment(
      fromBeat,
      toBeat,
      rawFromBeat,
      rawSegmentEnd,
      rawBeatOffset,
      cycleIndex + 1,
      snapshot,
    );
    rawFromBeat = rawSegmentEnd;
  }
}

function scheduleStep(clock: AudioClock, includePendingPast = false): void {
  const now = clock.now();
  scheduleDedupe.tick(now);
  collectFinished(now);
  const t = useTransportStore.getState();

  if (!t.isPlaying) {
    lastScheduledCtx = now;
    return;
  }

  const horizonCtx = now + SCHEDULE_AHEAD_S;
  const fromCtx = includePendingPast ? lastScheduledCtx : Math.max(lastScheduledCtx, now);
  if (horizonCtx <= fromCtx) return;

  const snapshot = rawTimelineAnchor;
  scheduleContextWindow(fromCtx, horizonCtx, t.loop, snapshot);
  lastScheduledCtx = horizonCtx;
}

export function runSchedulerTick(clock: AudioClock = activeClock): void {
  scheduleStep(clock);
}

export function startScheduler(clock: AudioClock = engineClock): void {
  if (cancelTimer !== null) return;
  activeClock = clock;
  captureRawTimelineAnchor();
  lastScheduledCtx = clock.now();
  resetLoopTracking();
  cancelTimer = clock.schedule(() => scheduleStep(clock), LOOKAHEAD_INTERVAL_MS);
}

export function stopScheduler(): void {
  cancelTimer?.();
  cancelTimer = null;
}

export function addProducer(p: EventProducer): () => void {
  producers.add(p);
  return () => producers.delete(p);
}

export function clearProducers(): void {
  producers = new Set();
}

/**
 * Return the scheduler's unfolded beat coordinate. It advances monotonically
 * across natural loop wraps and matches the `raw*` segment context fields.
 * Explicit seek/tempo/loop commands establish a new epoch.
 */
export function getRawSchedulerBeat(ctxTime = activeClock.now()): number {
  return beatAtSnapshot(ctxTime, rawTimelineAnchor);
}

/**
 * Reproduce lookahead after a producer-local change without starting a new
 * playback epoch. Stable loop-cycle generations let dedupe suppress unaffected
 * events while a caller selectively clears the reservations it is replacing.
 */
export function resyncScheduleAhead(
  ctxTime = activeClock.now(),
  clock: AudioClock = activeClock,
): void {
  lastScheduledCtx = Math.min(ctxTime, clock.now());
  if (useTransportStore.getState().isPlaying) scheduleStep(clock, true);
}

/** Reset the context window after a play-state, seek, tempo, or loop discontinuity. */
export function resyncSchedule(clock: AudioClock = activeClock): void {
  resyncScheduleAt(clock.now(), clock);
}

function isAudioClock(
  value: AudioClock | PositionDiscontinuity,
): value is AudioClock {
  return typeof value !== "string";
}

/**
 * Resynchronise from the exact context time captured by a transport event.
 * Visibility recovery is non-destructive because the scheduler keeps running
 * while the display loop is suspended. Command discontinuities instead rewind
 * the lookahead cursor to the captured command instant.
 */
export function resyncScheduleAt(
  ctxTime: number,
  clockOrReason: AudioClock | PositionDiscontinuity = activeClock,
  explicitReason?: PositionDiscontinuity,
): void {
  const clock = isAudioClock(clockOrReason) ? clockOrReason : activeClock;
  const reason = isAudioClock(clockOrReason)
    ? explicitReason
    : clockOrReason;

  if (reason === "visibility") {
    lastScheduledCtx = Math.max(
      lastScheduledCtx,
      Math.min(ctxTime, clock.now()),
    );
    if (useTransportStore.getState().isPlaying) scheduleStep(clock);
    return;
  }

  captureRawTimelineAnchor();
  resetLoopTracking();
  lastScheduledCtx = Math.min(ctxTime, clock.now());
  if (useTransportStore.getState().isPlaying) scheduleStep(clock, true);
}
