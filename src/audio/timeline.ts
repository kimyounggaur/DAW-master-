import { secondsToBeats, beatsToSeconds } from "@/model/time";

export interface TimelineAnchor {
  /** AudioContext time represented by this anchor. */
  ctxTime: number;
  /** Project beat at ctxTime. */
  beat: number;
  /** Tempo used from the anchor onward. */
  bpm: number;
}

export interface TimelineLoop {
  enabled: boolean;
  startBeat: number;
  endBeat: number;
}

let anchor: TimelineAnchor = { ctxTime: 0, beat: 0, bpm: 120 };

function assertFinite(label: string, value: number): void {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be finite`);
}

function assertBpm(bpm: number): void {
  assertFinite("bpm", bpm);
  if (bpm <= 0) throw new RangeError("bpm must be greater than zero");
}

export function getTimelineAnchor(): Readonly<TimelineAnchor> {
  return { ...anchor };
}

export function reanchor(ctxTime: number, beat: number, bpm: number): void {
  assertFinite("ctxTime", ctxTime);
  assertFinite("beat", beat);
  assertBpm(bpm);
  anchor = { ctxTime, beat, bpm };
}

export function beatAt(ctxTime: number): number {
  assertFinite("ctxTime", ctxTime);
  return anchor.beat + secondsToBeats(ctxTime - anchor.ctxTime, anchor.bpm);
}

export function ctxTimeAt(beat: number): number {
  assertFinite("beat", beat);
  return anchor.ctxTime + beatsToSeconds(beat - anchor.beat, anchor.bpm);
}

/**
 * Resolve a playing position through a loop. Crossing a boundary moves the
 * anchor to the exact context time of the most recent wrap, preventing a
 * frame-rate-dependent error from accumulating over repeated loops.
 */
export function loopAwareBeatAt(ctxTime: number, loop: TimelineLoop): number {
  const rawBeat = beatAt(ctxTime);
  const loopLength = loop.endBeat - loop.startBeat;
  if (
    !loop.enabled ||
    !Number.isFinite(loop.startBeat) ||
    !Number.isFinite(loop.endBeat) ||
    loopLength <= 0 ||
    rawBeat < loop.endBeat
  ) {
    return rawBeat;
  }

  const completedAdditionalLoops = Math.floor((rawBeat - loop.endBeat) / loopLength);
  const latestBoundaryBeat = loop.endBeat + completedAdditionalLoops * loopLength;
  const latestBoundaryCtxTime = ctxTimeAt(latestBoundaryBeat);
  reanchor(latestBoundaryCtxTime, loop.startBeat, anchor.bpm);
  return beatAt(ctxTime);
}
