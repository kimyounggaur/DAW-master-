import { useTransportStore } from "@/state/transportStore";
import { secondsToBeats, beatsToSeconds } from "@/model/time";
import { clearAudioPlayback } from "./clipScheduler";
import { resetMetronomeMemory } from "./metronome";
import { createEngineClock, type AudioClock } from "./clock";
import { LOOKAHEAD_INTERVAL_MS, SCHEDULE_AHEAD_S } from "./config";
import { getTimelineAnchor, type TimelineAnchor, type TimelineLoop } from "./timeline";

export interface ScheduleEvent {
  /** ctx time when event should fire */
  when: number;
  /** beat position at the time of event */
  beat: number;
}

export type EventProducer = (
  /** start beat (inclusive) */
  fromBeat: number,
  /** end beat (exclusive) */
  toBeat: number,
  /** translate beat → ctx time */
  beatToCtxTime: (beat: number) => number,
) => void;

const engineClock = createEngineClock();
let activeClock: AudioClock = engineClock;
let cancelTimer: (() => void) | null = null;
let lastScheduledCtx = 0;
let producers: Set<EventProducer> = new Set();

function beatAtSnapshot(ctxTime: number, snapshot: Readonly<TimelineAnchor>): number {
  return snapshot.beat + secondsToBeats(ctxTime - snapshot.ctxTime, snapshot.bpm);
}

function emitSegment(
  fromBeat: number,
  toBeat: number,
  rawBeatOffset: number,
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

  for (const producer of producers) producer(fromBeat, toBeat, beatToCtxTime);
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
    emitSegment(rawFromBeat, rawToBeat, 0, snapshot);
    return;
  }

  const loopLength = loop.endBeat - loop.startBeat;

  while (rawFromBeat < rawToBeat) {
    if (rawFromBeat < loop.endBeat) {
      const rawSegmentEnd = Math.min(rawToBeat, loop.endBeat);
      emitSegment(rawFromBeat, rawSegmentEnd, 0, snapshot);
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

    emitSegment(fromBeat, toBeat, rawBeatOffset, snapshot);
    rawFromBeat = rawSegmentEnd;
  }
}

function scheduleStep(clock: AudioClock, includePendingPast = false): void {
  const now = clock.now();
  const t = useTransportStore.getState();

  if (!t.isPlaying) {
    lastScheduledCtx = now;
    return;
  }

  const horizonCtx = now + SCHEDULE_AHEAD_S;
  const fromCtx = includePendingPast ? lastScheduledCtx : Math.max(lastScheduledCtx, now);
  if (horizonCtx <= fromCtx) return;

  const snapshot = getTimelineAnchor();
  scheduleContextWindow(fromCtx, horizonCtx, t.loop, snapshot);
  lastScheduledCtx = horizonCtx;
}

export function runSchedulerTick(clock: AudioClock = activeClock): void {
  scheduleStep(clock);
}

export function startScheduler(clock: AudioClock = engineClock): void {
  if (cancelTimer !== null) return;
  activeClock = clock;
  lastScheduledCtx = clock.now();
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

/** Reset the context window after a play-state, seek, tempo, or loop discontinuity. */
export function resyncSchedule(clock: AudioClock = activeClock): void {
  resyncScheduleAt(clock.now(), clock);
}

/** Resynchronise from the exact context time captured by a transport command. */
export function resyncScheduleAt(
  ctxTime: number,
  clock: AudioClock = activeClock,
): void {
  clearAudioPlayback();
  resetMetronomeMemory();
  lastScheduledCtx = Math.min(ctxTime, clock.now());
  if (useTransportStore.getState().isPlaying) scheduleStep(clock, true);
}
