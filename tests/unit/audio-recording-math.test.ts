import { describe, expect, it } from "vitest";
import {
  beatsPerBar,
  buildCountInClicks,
  compensatedRecordingStartBeat,
  compensatedRecordingWindow,
  countInBeats,
  recordedLengthBeats,
  recordingStartContextTime,
  totalInputLatencySeconds,
} from "@/audio/recording/math";

describe("audio recording timing", () => {
  it.each([
    [[4, 4] as const, 4],
    [[3, 4] as const, 3],
    [[6, 8] as const, 6],
    [[12, 8] as const, 12],
  ])("matches the app-wide numerator-based project bar for %s", (timeSig, expected) => {
    expect(beatsPerBar(timeSig)).toBe(expected);
    expect(countInBeats(2, timeSig)).toBe(expected * 2);
  });

  it("schedules an accented two-bar 6/8 count-in on AudioContext time", () => {
    const clicks = buildCountInClicks({
      startCtxTime: 10,
      bars: 2,
      timeSig: [6, 8],
      bpm: 120,
    });
    expect(clicks).toHaveLength(12);
    expect(clicks.map((click) => click.when)).toEqual([
      10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 15.5,
    ]);
    expect(clicks.map((click) => click.accent)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(
      recordingStartContextTime({
        countInStartCtxTime: 10,
        bars: 2,
        timeSig: [6, 8],
        bpm: 120,
      }),
    ).toBe(16);
  });

  it("combines browser latency with a genuinely signed manual adjustment", () => {
    expect(
      totalInputLatencySeconds({
        baseLatency: 0.01,
        outputLatency: 0.02,
        manualLatencyMs: 20,
      }),
    ).toBeCloseTo(0.05);
    expect(
      compensatedRecordingStartBeat({
        capturedAtBeat: 4,
        bpm: 120,
        baseLatency: 0.01,
        outputLatency: 0.02,
        manualLatencyMs: 20,
      }),
    ).toBeCloseTo(3.9);
    expect(
      totalInputLatencySeconds({
        baseLatency: 0.01,
        outputLatency: 0.01,
        manualLatencyMs: -100,
      }),
    ).toBeCloseTo(-0.08);
    expect(
      compensatedRecordingStartBeat({
        capturedAtBeat: 4,
        bpm: 120,
        baseLatency: 0.01,
        outputLatency: 0.01,
        manualLatencyMs: -100,
      }),
    ).toBeCloseTo(4.16);
    expect(
      compensatedRecordingStartBeat({
        capturedAtBeat: 0.02,
        bpm: 120,
        baseLatency: 0.2,
        outputLatency: 0.2,
        manualLatencyMs: 0,
      }),
    ).toBe(0);

    expect(
      compensatedRecordingWindow({
        capturedAtBeat: 0,
        recordedBeats: 2,
        bpm: 120,
        baseLatency: 0.01,
        outputLatency: 0.02,
        manualLatencyMs: 20,
      }),
    ).toEqual({ startBeat: 0, sourceOffsetBeats: 0.1, lengthBeats: 1.9 });
  });

  it("uses captured Float32 frame count for clip length", () => {
    expect(recordedLengthBeats(48_000, 48_000, 120)).toBe(2);
    expect(recordedLengthBeats(132_300, 44_100, 90)).toBe(4.5);
    expect(recordedLengthBeats(0, 48_000, 120)).toBe(0);
  });
});
