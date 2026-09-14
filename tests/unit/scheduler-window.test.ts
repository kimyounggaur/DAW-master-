import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import type { AudioClock } from "@/audio/clock";
import {
  addProducer,
  clearProducers,
  resyncSchedule,
  runSchedulerTick,
  stopScheduler,
} from "@/audio/scheduler";
import { getTimelineAnchor, reanchor } from "@/audio/timeline";
import { useTransportStore } from "@/state/transportStore";

vi.mock("@/audio/clipScheduler", () => ({
  clearAudioPlayback: vi.fn(),
}));

vi.mock("@/audio/metronome", () => ({
  resetMetronomeMemory: vi.fn(),
}));

interface Segment {
  fromBeat: number;
  toBeat: number;
  beatToCtxTime: (beat: number) => number;
}

describe("scheduler context windows", () => {
  let clock: ManualAudioClock;
  let segments: Segment[];
  let removeProducer: (() => void) | null;

  beforeEach(() => {
    stopScheduler();
    clearProducers();
    clock = createManualClock();
    segments = [];
    removeProducer = addProducer((fromBeat, toBeat, beatToCtxTime) => {
      segments.push({ fromBeat, toBeat, beatToCtxTime });
    });
    useTransportStore.setState({
      isPlaying: true,
      isRecording: false,
      loop: { enabled: false, startBeat: 0, endBeat: 4 },
      metronomeOn: false,
    });
  });

  afterEach(() => {
    removeProducer?.();
    stopScheduler();
    clearProducers();
  });

  it("schedules both sides of a loop boundary in one tick", () => {
    reanchor(0, 3.9, 120);
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 4 },
    });
    resyncSchedule(clock);

    runSchedulerTick(clock);

    expect(segments).toHaveLength(2);
    expect(segments[0]?.fromBeat).toBeCloseTo(3.9, 10);
    expect(segments[0]?.toBeat).toBeCloseTo(4, 10);
    expect(segments[0]?.beatToCtxTime(3.9)).toBeCloseTo(0, 10);
    expect(segments[0]?.beatToCtxTime(4)).toBeCloseTo(0.05, 10);
    expect(segments[1]?.fromBeat).toBeCloseTo(0, 10);
    expect(segments[1]?.toBeat).toBeCloseTo(0.14, 10);
    expect(segments[1]?.beatToCtxTime(0)).toBeCloseTo(0.05, 10);
    expect(segments[1]?.beatToCtxTime(0.14)).toBeCloseTo(0.12, 10);
    expect(getTimelineAnchor()).toEqual({ ctxTime: 0, beat: 3.9, bpm: 120 });
  });

  it("handles multiple wraps inside one lookahead window", () => {
    reanchor(0, 0, 300);
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 0.25 },
    });
    resyncSchedule(clock);

    runSchedulerTick(clock);

    expect(segments).toHaveLength(3);
    expect(segments.map(({ fromBeat }) => fromBeat)).toEqual([0, 0, 0]);
    expect(segments[0]?.toBeat).toBeCloseTo(0.25, 10);
    expect(segments[1]?.toBeat).toBeCloseTo(0.25, 10);
    expect(segments[2]?.toBeat).toBeCloseTo(0.1, 10);
    expect(segments[0]?.beatToCtxTime(0)).toBeCloseTo(0, 10);
    expect(segments[1]?.beatToCtxTime(0)).toBeCloseTo(0.05, 10);
    expect(segments[2]?.beatToCtxTime(0)).toBeCloseTo(0.1, 10);
  });

  it("skips a delayed background backlog and keeps mapper snapshots immutable", () => {
    reanchor(0, 0, 120);
    resyncSchedule(clock);
    segments = [];
    clock.advance(30);

    runSchedulerTick(clock);

    expect(segments).toHaveLength(1);
    const segment = segments[0];
    expect(segment?.fromBeat).toBeCloseTo(60, 10);
    expect(segment?.toBeat).toBeCloseTo(60.24, 10);
    expect(segment?.beatToCtxTime(60)).toBeCloseTo(30, 10);
    expect(segment?.beatToCtxTime(60.24)).toBeCloseTo(30.12, 10);

    reanchor(100, 999, 60);
    expect(segment?.beatToCtxTime(60)).toBeCloseTo(30, 10);
    expect(segment?.beatToCtxTime(60.24)).toBeCloseTo(30.12, 10);
  });

  it("includes the exact play boundary when currentTime advances during resync", () => {
    let currentTime = 0;
    const advancingClock: AudioClock = {
      now: () => {
        const captured = currentTime;
        currentTime += 0.003;
        return captured;
      },
      sampleRate: () => 48_000,
      schedule: () => () => undefined,
    };
    reanchor(0, 0, 120);
    resyncSchedule(advancingClock);

    expect(segments[0]?.fromBeat).toBe(0);
    expect(segments[0]?.beatToCtxTime(0)).toBe(0);
  });
});
