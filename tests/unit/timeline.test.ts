import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import {
  configurePositionBus,
  getPositionBeats,
  seek,
  setPositionBpm,
  setPositionPlaying,
} from "@/audio/positionBus";
import {
  beatAt,
  ctxTimeAt,
  getTimelineAnchor,
  loopAwareBeatAt,
  reanchor,
  type TimelineLoop,
} from "@/audio/timeline";

const NO_LOOP: TimelineLoop = {
  enabled: false,
  startBeat: 0,
  endBeat: 16,
};

describe("timeline anchor", () => {
  let clock: ManualAudioClock;

  beforeEach(() => {
    clock = createManualClock();
    configurePositionBus(clock, 120, NO_LOOP, false);
    seek(0);
    reanchor(0, 0, 120);
  });

  afterEach(() => {
    setPositionPlaying(false, 0);
    configurePositionBus(createManualClock(), 120, NO_LOOP, false);
    seek(0);
    reanchor(0, 0, 120);
  });

  it("round-trips context time and beat around a non-zero anchor", () => {
    reanchor(12.5, 37.25, 137);

    for (const ctxTime of [0, 12.5, 13.75, 120.125]) {
      expect(ctxTimeAt(beatAt(ctxTime))).toBeCloseTo(ctxTime, 10);
    }
    for (const beat of [0, 37.25, 41.5, 512.125]) {
      expect(beatAt(ctxTimeAt(beat))).toBeCloseTo(beat, 10);
    }
  });

  it("keeps a seeked position frozen until playback starts", () => {
    configurePositionBus(clock, 120, NO_LOOP, false);
    seek(7.5);

    clock.advance(10);
    expect(getPositionBeats()).toBe(7.5);

    setPositionPlaying(true);
    clock.advance(1);
    expect(getPositionBeats()).toBeCloseTo(9.5, 10);

    seek(3);
    clock.advance(0.5);
    expect(getPositionBeats()).toBeCloseTo(4, 10);

    setPositionPlaying(false);
    clock.advance(5);
    expect(getPositionBeats()).toBeCloseTo(4, 10);
  });

  it("preserves position across consecutive BPM changes", () => {
    configurePositionBus(clock, 120, NO_LOOP, false);
    seek(0);
    setPositionPlaying(true);

    clock.advance(2);
    expect(getPositionBeats()).toBeCloseTo(4, 10);

    setPositionBpm(60);
    expect(getPositionBeats()).toBeCloseTo(4, 10);
    clock.advance(3);
    expect(getPositionBeats()).toBeCloseTo(7, 10);

    setPositionBpm(180);
    expect(getPositionBeats()).toBeCloseTo(7, 10);
    clock.advance(2);
    expect(getPositionBeats()).toBeCloseTo(13, 10);
  });

  it("does not accumulate position error across more than 100 loop wraps", () => {
    const loop: TimelineLoop = { enabled: true, startBeat: 4, endBeat: 8 };
    const bpm = 123;
    const loopDurationSeconds = ((loop.endBeat - loop.startBeat) * 60) / bpm;
    const fractionalBeat = 0.375;
    const fractionalSeconds = (fractionalBeat * 60) / bpm;
    reanchor(0, loop.startBeat, bpm);

    for (let wrap = 1; wrap <= 256; wrap += 1) {
      const ctxTime = wrap * loopDurationSeconds + fractionalSeconds;
      expect(loopAwareBeatAt(ctxTime, loop)).toBeCloseTo(
        loop.startBeat + fractionalBeat,
        9,
      );
    }

    const currentAnchor = getTimelineAnchor();
    expect(currentAnchor.beat).toBe(loop.startBeat);
    expect(currentAnchor.bpm).toBe(bpm);
  });

  it("treats disabled and invalid loop ranges as linear playback", () => {
    const invalidLoops: TimelineLoop[] = [
      { enabled: false, startBeat: 4, endBeat: 8 },
      { enabled: true, startBeat: 4, endBeat: 4 },
      { enabled: true, startBeat: 8, endBeat: 4 },
      { enabled: true, startBeat: Number.NaN, endBeat: 8 },
      { enabled: true, startBeat: 4, endBeat: Number.POSITIVE_INFINITY },
    ];

    for (const loop of invalidLoops) {
      reanchor(0, 2, 120);
      expect(() => loopAwareBeatAt(10, loop)).not.toThrow();
      expect(loopAwareBeatAt(10, loop)).toBeCloseTo(22, 10);
      expect(getTimelineAnchor()).toEqual({ ctxTime: 0, beat: 2, bpm: 120 });
    }
  });

  it("rejects non-finite anchors and non-positive BPM values", () => {
    expect(() => reanchor(Number.NaN, 0, 120)).toThrow(RangeError);
    expect(() => reanchor(0, Number.POSITIVE_INFINITY, 120)).toThrow(RangeError);
    expect(() => reanchor(0, 0, 0)).toThrow(RangeError);
    expect(() => reanchor(0, 0, Number.NaN)).toThrow(RangeError);
  });
});
