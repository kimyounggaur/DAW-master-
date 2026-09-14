import { beatsToSeconds, secondsToBeats } from "@/model/time";

export const MIN_CLIP_EDGE_FADE_SECONDS = 0.005;

const TIME_EPSILON_SECONDS = 1e-9;

export interface AudioClipWindowInput {
  readonly bpm: number;
  readonly clipLengthBeats: number;
  readonly clipOffsetBeats: number;
  readonly pitchSemitones: number;
  readonly windowLocalFromBeat: number;
  readonly windowLocalToBeat: number;
  readonly windowStartCtxTime: number;
  readonly nowCtxTime: number;
  readonly bufferDurationSeconds: number;
  readonly hardStopCtxTime?: number;
}

export interface AudioClipWindow {
  /** AudioContext time at which this source must start. */
  readonly startsAt: number;
  /** AudioContext time at which the pitched source actually becomes silent. */
  readonly endsAt: number;
  /** Position in the original buffer. Web Audio defines this in buffer seconds. */
  readonly sourceOffsetSeconds: number;
  /** Amount of original buffer to consume. Web Audio defines this in buffer seconds. */
  readonly sourceDurationSeconds: number;
  readonly playbackRate: number;
  /** Audible time already elapsed in the clip envelope at `startsAt`. */
  readonly envelopeElapsedSeconds: number;
  /** Full pitched duration used as the clip envelope's time domain. */
  readonly envelopeDurationSeconds: number;
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

/**
 * Calculate a single source occurrence without touching Web Audio state.
 *
 * `AudioBufferSourceNode.start()` takes offset and duration in source-buffer
 * seconds. Playback rate changes the audible wall-clock duration, never those
 * two arguments. Keeping that distinction here prevents double-applying pitch.
 */
export function computeAudioClipWindow(
  input: Readonly<AudioClipWindowInput>,
): AudioClipWindow | null {
  if (
    !isPositiveFinite(input.bpm) ||
    !isPositiveFinite(input.clipLengthBeats) ||
    !Number.isFinite(input.clipOffsetBeats) ||
    input.clipOffsetBeats < 0 ||
    !Number.isFinite(input.pitchSemitones) ||
    !Number.isFinite(input.windowLocalFromBeat) ||
    !Number.isFinite(input.windowLocalToBeat) ||
    !Number.isFinite(input.windowStartCtxTime) ||
    !Number.isFinite(input.nowCtxTime) ||
    !isPositiveFinite(input.bufferDurationSeconds)
  ) {
    return null;
  }

  const playbackRate = 2 ** (input.pitchSemitones / 12);
  if (!isPositiveFinite(playbackRate)) return null;

  const localFromBeat = Math.max(0, input.windowLocalFromBeat);
  const localToBeat = Math.min(input.clipLengthBeats, input.windowLocalToBeat);
  if (localToBeat <= localFromBeat) return null;

  const startsAt = Math.max(input.windowStartCtxTime, input.nowCtxTime);
  const lateSeconds = Math.max(0, startsAt - input.windowStartCtxTime);
  const localPlayBeat = localFromBeat + secondsToBeats(lateSeconds, input.bpm);
  if (localPlayBeat >= localToBeat - TIME_EPSILON_SECONDS) return null;

  const clipSourceOffsetSeconds = beatsToSeconds(input.clipOffsetBeats, input.bpm);
  // localPlayBeat is transport time. A varispeed source consumes `rate` times
  // that many buffer seconds, so a seek must advance through the buffer by the
  // same amount that uninterrupted playback would already have consumed.
  const consumedSourceSeconds =
    beatsToSeconds(localPlayBeat, input.bpm) * playbackRate;
  const sourceOffsetSeconds = clipSourceOffsetSeconds + consumedSourceSeconds;
  if (
    sourceOffsetSeconds < 0 ||
    sourceOffsetSeconds >= input.bufferDurationSeconds - TIME_EPSILON_SECONDS
  ) {
    return null;
  }

  const fullClipSourceSeconds = Math.min(
    beatsToSeconds(input.clipLengthBeats, input.bpm),
    input.bufferDurationSeconds - clipSourceOffsetSeconds,
  );
  const desiredRemainingSourceSeconds = Math.min(
    fullClipSourceSeconds - consumedSourceSeconds,
    input.bufferDurationSeconds - sourceOffsetSeconds,
  );
  if (
    fullClipSourceSeconds <= TIME_EPSILON_SECONDS ||
    desiredRemainingSourceSeconds <= TIME_EPSILON_SECONDS
  ) {
    return null;
  }

  let sourceDurationSeconds = desiredRemainingSourceSeconds;
  if (input.hardStopCtxTime !== undefined) {
    if (!Number.isFinite(input.hardStopCtxTime)) return null;
    const availableAudibleSeconds = input.hardStopCtxTime - startsAt;
    if (availableAudibleSeconds <= TIME_EPSILON_SECONDS) return null;
    sourceDurationSeconds = Math.min(
      sourceDurationSeconds,
      availableAudibleSeconds * playbackRate,
    );
  }
  if (sourceDurationSeconds <= TIME_EPSILON_SECONDS) return null;

  const audibleDurationSeconds = sourceDurationSeconds / playbackRate;
  return {
    startsAt,
    endsAt: startsAt + audibleDurationSeconds,
    sourceOffsetSeconds,
    sourceDurationSeconds,
    playbackRate,
    envelopeElapsedSeconds: consumedSourceSeconds / playbackRate,
    envelopeDurationSeconds: fullClipSourceSeconds / playbackRate,
  };
}

export interface ClipFadeDurations {
  readonly fadeInSeconds: number;
  readonly fadeOutSeconds: number;
}

/** Scale overlapping fades proportionally instead of allowing inverted ramps. */
export function computeClipFadeDurations(
  fadeInBeats: number,
  fadeOutBeats: number,
  bpm: number,
  envelopeDurationSeconds: number,
  playbackRate = 1,
): ClipFadeDurations {
  if (
    !isPositiveFinite(bpm) ||
    !isPositiveFinite(envelopeDurationSeconds) ||
    !isPositiveFinite(playbackRate)
  ) {
    return { fadeInSeconds: 0, fadeOutSeconds: 0 };
  }

  let fadeInSeconds = Number.isFinite(fadeInBeats)
    ? Math.max(0, beatsToSeconds(fadeInBeats, bpm) / playbackRate)
    : 0;
  let fadeOutSeconds = Number.isFinite(fadeOutBeats)
    ? Math.max(0, beatsToSeconds(fadeOutBeats, bpm) / playbackRate)
    : 0;
  const total = fadeInSeconds + fadeOutSeconds;
  if (total > envelopeDurationSeconds && total > 0) {
    const scale = envelopeDurationSeconds / total;
    fadeInSeconds *= scale;
    fadeOutSeconds *= scale;
  }

  return { fadeInSeconds, fadeOutSeconds };
}

/** Gain multiplier at an absolute point in the pitched clip envelope. */
export function clipEnvelopeGainAt(
  elapsedSeconds: number,
  durationSeconds: number,
  fades: Readonly<ClipFadeDurations>,
): number {
  if (!Number.isFinite(elapsedSeconds) || !isPositiveFinite(durationSeconds)) {
    return 0;
  }

  const elapsed = Math.max(0, Math.min(durationSeconds, elapsedSeconds));
  const fadeInGain = fades.fadeInSeconds > 0
    ? Math.min(1, elapsed / fades.fadeInSeconds)
    : 1;
  const remaining = durationSeconds - elapsed;
  const fadeOutGain = fades.fadeOutSeconds > 0
    ? Math.min(1, remaining / fades.fadeOutSeconds)
    : 1;
  return Math.max(0, Math.min(fadeInGain, fadeOutGain));
}
