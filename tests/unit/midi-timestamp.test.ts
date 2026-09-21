import { describe, expect, it } from "vitest";
import { midiTimestampToBeat, midiTimestampToContextTime } from "@/audio/midi";

describe("MIDI event timestamp conversion", () => {
  it("maps performance time onto AudioContext time and timeline beats", () => {
    const snapshot = { contextTime: 20, performanceNow: 5_000 };
    expect(midiTimestampToContextTime(4_950, snapshot)).toBeCloseTo(19.95);
    expect(midiTimestampToBeat(4_950, snapshot, 8, 120)).toBeCloseTo(7.9);
  });

  it("normalizes epoch timestamps and bounds corrupt event timing", () => {
    const snapshot = {
      contextTime: 10,
      performanceNow: 2_000,
      performanceTimeOrigin: 1_700_000_000_000,
    };
    expect(midiTimestampToContextTime(1_700_000_001_975, snapshot)).toBeCloseTo(9.975);
    expect(midiTimestampToContextTime(1, snapshot)).toBe(9);
    expect(midiTimestampToContextTime(99_999, snapshot)).toBe(10.25);
    expect(midiTimestampToContextTime(Number.NaN, snapshot)).toBe(10);
  });
});
