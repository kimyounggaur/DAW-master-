import { engine } from "./engine";
import type { AudioClock } from "./clock";
import { loopAwareBeatAt, reanchor, type TimelineLoop } from "./timeline";

export type PositionListener = (beat: number) => void;
export type PositionDiscontinuity =
  | "play"
  | "pause"
  | "stop"
  | "seek"
  | "bpm"
  | "loop"
  | "visibility"
  | "project-load";
export interface PositionDiscontinuityEvent {
  readonly reason: PositionDiscontinuity;
  readonly ctxTime: number;
  readonly beat: number;
}
export type PositionDiscontinuityListener = (event: PositionDiscontinuityEvent) => void;

const listeners = new Set<PositionListener>();
const discontinuityListeners = new Set<PositionDiscontinuityListener>();

let now = (): number => engine.currentTime;
let bpm = 120;
let loop: TimelineLoop = { enabled: false, startBeat: 0, endBeat: 16 };
let playing = false;
let frozenBeat = 0;

function safeBeat(beat: number): number {
  return Number.isFinite(beat) ? Math.max(0, beat) : 0;
}

function playingBeatAt(ctxTime: number): number {
  const current = loopAwareBeatAt(ctxTime, loop);
  frozenBeat = safeBeat(current);
  return frozenBeat;
}

function currentBeatAt(ctxTime: number): number {
  return playing ? playingBeatAt(ctxTime) : frozenBeat;
}

function notify(beat: number): void {
  for (const listener of listeners) listener(beat);
}

function notifyDiscontinuity(reason: PositionDiscontinuity, ctxTime: number, beat: number): void {
  const event = Object.freeze({ reason, ctxTime, beat });
  for (const listener of discontinuityListeners) listener(event);
}

/** Return the authoritative project position without touching React state. */
export function getPositionBeats(): number {
  return currentBeatAt(now());
}

/** Subscribe to display-rate position updates. The current value is emitted immediately. */
export function subscribePosition(listener: PositionListener): () => void {
  listeners.add(listener);
  listener(getPositionBeats());
  return () => listeners.delete(listener);
}

/** Subscribe to transport discontinuities that require scheduler resynchronisation. */
export function subscribePositionDiscontinuity(
  listener: PositionDiscontinuityListener,
): () => void {
  discontinuityListeners.add(listener);
  return () => discontinuityListeners.delete(listener);
}

/** Seek both paused and playing transports to an absolute project beat. */
export function seek(beat: number): void {
  const nextBeat = safeBeat(beat);
  const ctxTime = now();
  frozenBeat = nextBeat;
  reanchor(ctxTime, nextBeat, bpm);
  notify(nextBeat);
  notifyDiscontinuity("seek", ctxTime, nextBeat);
}

/** @internal Bind the bus to the clock owned by the active transport. */
export function configurePositionBus(
  clock: AudioClock,
  nextBpm: number,
  nextLoop: TimelineLoop,
  isPlaying: boolean,
): void {
  const preservedBeat = currentBeatAt(now());
  now = clock.now;
  bpm = nextBpm;
  loop = { ...nextLoop };
  playing = isPlaying;
  frozenBeat = preservedBeat;
  reanchor(now(), preservedBeat, bpm);
  notify(preservedBeat);
}

/** @internal Reanchor on a play/pause/stop transition. */
export function setPositionPlaying(
  isPlaying: boolean,
  resetBeat?: number,
  stoppedReason: "pause" | "stop" = "stop",
): void {
  const ctxTime = now();
  const currentBeat = currentBeatAt(ctxTime);
  playing = isPlaying;
  frozenBeat = resetBeat === undefined ? currentBeat : safeBeat(resetBeat);
  reanchor(ctxTime, frozenBeat, bpm);
  notify(frozenBeat);
  notifyDiscontinuity(isPlaying ? "play" : stoppedReason, ctxTime, frozenBeat);
}

/**
 * Start playback from a context-time anchor chosen by an audio operation.
 * Recording uses this to align the arrangement with the exact Worklet frame
 * after a count-in even if the JavaScript timer fires a little late.
 */
export function setPositionPlayingAt(ctxTime: number, beat: number): void {
  const nextCtxTime = Number.isFinite(ctxTime) ? Math.max(0, ctxTime) : now();
  const nextBeat = safeBeat(beat);
  playing = true;
  frozenBeat = nextBeat;
  reanchor(nextCtxTime, nextBeat, bpm);
  const presentedBeat = currentBeatAt(now());
  notify(presentedBeat);
  notifyDiscontinuity("play", nextCtxTime, nextBeat);
}

/** @internal Preserve the current beat while changing the tempo anchor. */
export function setPositionBpm(nextBpm: number): void {
  if (nextBpm === bpm) return;
  const ctxTime = now();
  const currentBeat = currentBeatAt(ctxTime);
  bpm = nextBpm;
  frozenBeat = currentBeat;
  reanchor(ctxTime, currentBeat, bpm);
  notify(currentBeat);
  notifyDiscontinuity("bpm", ctxTime, currentBeat);
}

/** @internal Reset position and tempo after replacing the active project. */
export function setPositionProjectLoaded(nextBpm: number): void {
  const ctxTime = now();
  bpm = nextBpm;
  frozenBeat = 0;
  reanchor(ctxTime, frozenBeat, bpm);
  notify(frozenBeat);
  notifyDiscontinuity("project-load", ctxTime, frozenBeat);
}

/** @internal Update loop bounds without moving a paused playhead. */
export function setPositionLoop(nextLoop: TimelineLoop): void {
  const ctxTime = now();
  const currentBeat = currentBeatAt(ctxTime);
  loop = { ...nextLoop };
  if (playing) {
    reanchor(ctxTime, currentBeat, bpm);
    frozenBeat = playingBeatAt(ctxTime);
  } else {
    frozenBeat = currentBeat;
    reanchor(ctxTime, currentBeat, bpm);
  }
  notify(frozenBeat);
  notifyDiscontinuity("loop", ctxTime, frozenBeat);
}

/** @internal Publish a lightweight display tick to non-React consumers. */
export function publishPosition(): void {
  notify(getPositionBeats());
}

/**
 * @internal Refresh display subscribers after a hidden tab becomes visible.
 *
 * The audio scheduler continues while the display loop is suspended. Keeping
 * the anchor intact preserves its unfolded loop coordinate and prevents an
 * already-scheduled lookahead window from becoming a new loop occurrence.
 */
export function resyncPosition(): void {
  const ctxTime = now();
  const currentBeat = currentBeatAt(ctxTime);
  frozenBeat = currentBeat;
  notify(currentBeat);
  notifyDiscontinuity("visibility", ctxTime, currentBeat);
}
