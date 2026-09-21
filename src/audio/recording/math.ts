import { beatsToSeconds, secondsToBeats } from "@/model/time";

const DEFAULT_BPM = 120;
const DEFAULT_BEATS_PER_BAR = 4;

function finitePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function beatsPerBar(timeSig: readonly [number, number]): number {
  // FlowDAW's timeline beat unit follows the time-signature numerator across
  // snapping, bar labels, launcher scenes, and the regular metronome. Keep
  // count-in in that same project coordinate so 6/8 occupies six DAW beats.
  return finitePositive(timeSig[0], DEFAULT_BEATS_PER_BAR);
}

export function countInBeats(bars: 1 | 2, timeSig: readonly [number, number]): number {
  return bars * beatsPerBar(timeSig);
}

export interface CountInClick {
  readonly beatOffset: number;
  readonly when: number;
  readonly accent: boolean;
}

export function buildCountInClicks(options: {
  readonly startCtxTime: number;
  readonly bars: 1 | 2;
  readonly timeSig: readonly [number, number];
  readonly bpm: number;
}): CountInClick[] {
  const barBeats = beatsPerBar(options.timeSig);
  const totalBeats = countInBeats(options.bars, options.timeSig);
  const wholeClicks = Math.max(1, Math.ceil(totalBeats - 1e-9));
  const bpm = finitePositive(options.bpm, DEFAULT_BPM);
  return Array.from({ length: wholeClicks }, (_, index) => ({
    beatOffset: index,
    when: options.startCtxTime + beatsToSeconds(index, bpm),
    accent: Math.abs(index % barBeats) < 1e-9,
  }));
}

export function recordingStartContextTime(options: {
  readonly countInStartCtxTime: number;
  readonly bars: 1 | 2;
  readonly timeSig: readonly [number, number];
  readonly bpm: number;
}): number {
  return (
    options.countInStartCtxTime +
    beatsToSeconds(
      countInBeats(options.bars, options.timeSig),
      finitePositive(options.bpm, DEFAULT_BPM),
    )
  );
}

export function totalInputLatencySeconds(options: {
  readonly baseLatency?: number | undefined;
  readonly outputLatency?: number | undefined;
  readonly manualLatencyMs: number;
}): number {
  const baseLatency = Number.isFinite(options.baseLatency)
    ? Math.max(0, options.baseLatency ?? 0)
    : 0;
  const outputLatency = Number.isFinite(options.outputLatency)
    ? Math.max(0, options.outputLatency ?? 0)
    : 0;
  const manualLatency = Number.isFinite(options.manualLatencyMs)
    ? options.manualLatencyMs / 1_000
    : 0;
  return baseLatency + outputLatency + manualLatency;
}

/** Positive latency compensation moves the clip earlier on the project timeline. */
export function compensatedRecordingStartBeat(options: {
  readonly capturedAtBeat: number;
  readonly bpm: number;
  readonly baseLatency?: number | undefined;
  readonly outputLatency?: number | undefined;
  readonly manualLatencyMs: number;
}): number {
  const capturedAtBeat = Number.isFinite(options.capturedAtBeat)
    ? Math.max(0, options.capturedAtBeat)
    : 0;
  const latencyBeats = secondsToBeats(
    totalInputLatencySeconds(options),
    finitePositive(options.bpm, DEFAULT_BPM),
  );
  return Math.max(0, capturedAtBeat - latencyBeats);
}

export interface CompensatedRecordingWindow {
  readonly startBeat: number;
  /** Source time cropped when an earlier shift would cross project beat zero. */
  readonly sourceOffsetBeats: number;
  readonly lengthBeats: number;
}

/**
 * Resolve latency compensation into a non-negative timeline clip. At beat zero
 * the unavailable negative timeline space is represented by an equal source
 * offset, preventing the leading input latency from surviving in the take.
 */
export function compensatedRecordingWindow(options: {
  readonly capturedAtBeat: number;
  readonly recordedBeats: number;
  readonly bpm: number;
  readonly baseLatency?: number | undefined;
  readonly outputLatency?: number | undefined;
  readonly manualLatencyMs: number;
}): CompensatedRecordingWindow {
  const capturedAtBeat = Number.isFinite(options.capturedAtBeat)
    ? Math.max(0, options.capturedAtBeat)
    : 0;
  const recordedBeats = Number.isFinite(options.recordedBeats)
    ? Math.max(0, options.recordedBeats)
    : 0;
  const latencyBeats = secondsToBeats(
    totalInputLatencySeconds(options),
    finitePositive(options.bpm, DEFAULT_BPM),
  );
  const rawStartBeat = capturedAtBeat - latencyBeats;
  const sourceOffsetBeats = Math.max(0, -rawStartBeat);
  return {
    startBeat: Math.max(0, rawStartBeat),
    sourceOffsetBeats,
    lengthBeats: Math.max(0, recordedBeats - sourceOffsetBeats),
  };
}

export function recordedLengthBeats(frameCount: number, sampleRate: number, bpm: number): number {
  if (!Number.isFinite(frameCount) || frameCount <= 0) return 0;
  const rate = finitePositive(sampleRate, 48_000);
  return secondsToBeats(frameCount / rate, finitePositive(bpm, DEFAULT_BPM));
}
