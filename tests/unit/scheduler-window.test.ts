import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import type { AudioClock } from "@/audio/clock";
import {
  addProducer,
  clearProducers,
  getRawSchedulerBeat,
  resyncSchedule,
  resyncScheduleAhead,
  resyncScheduleAt,
  runSchedulerTick,
  stopScheduler,
  type ScheduleSegmentContext,
} from "@/audio/scheduler";
import { currentGeneration } from "@/audio/playbackSession";
import { getTimelineAnchor, reanchor } from "@/audio/timeline";
import {
  configurePositionBus,
  getPositionBeats,
  resyncPosition,
} from "@/audio/positionBus";
import { useTransportStore } from "@/state/transportStore";

interface Segment {
  fromBeat: number;
  toBeat: number;
  beatToCtxTime: (beat: number) => number;
  context: Readonly<ScheduleSegmentContext>;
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
    removeProducer = addProducer((fromBeat, toBeat, beatToCtxTime, context) => {
      segments.push({ fromBeat, toBeat, beatToCtxTime, context });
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
    const generationBefore = currentGeneration();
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
    expect(segments.map(({ context }) => context.generation)).toEqual([
      generationBefore,
      generationBefore + 1,
    ]);
    expect(segments.map(({ context }) => context.loopCycle)).toEqual([0, 1]);
    expect(segments[0]?.context.rawFromBeat).toBeCloseTo(3.9, 10);
    expect(segments[0]?.context.rawToBeat).toBeCloseTo(4, 10);
    expect(segments[0]?.context.rawBeatOffset).toBe(0);
    expect(segments[1]?.context.rawFromBeat).toBeCloseTo(4, 10);
    expect(segments[1]?.context.rawToBeat).toBeCloseTo(4.14, 10);
    expect(segments[1]?.context.rawBeatOffset).toBe(4);
    expect(Object.isFrozen(segments[0]?.context)).toBe(true);
    expect(getTimelineAnchor()).toEqual({ ctxTime: 0, beat: 3.9, bpm: 120 });

    clock.advance(0.025);
    runSchedulerTick(clock);
    expect(currentGeneration()).toBe(generationBefore + 1);
    expect(segments.at(-1)?.context.loopCycle).toBe(1);
  });

  it("handles multiple wraps inside one lookahead window", () => {
    const generationBefore = currentGeneration();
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
    expect(segments.map(({ context }) => context.generation)).toEqual([
      generationBefore,
      generationBefore + 1,
      generationBefore + 2,
    ]);
    expect(segments.map(({ context }) => context.loopCycle)).toEqual([0, 1, 2]);
    expect(segments.map(({ context }) => context.rawBeatOffset)).toEqual([
      0,
      0.25,
      0.5,
    ]);
    expect(segments[2]?.context.rawFromBeat).toBeCloseTo(0.5, 10);
    expect(segments[2]?.context.rawToBeat).toBeCloseTo(0.6, 10);
  });

  it("preserves the unfolded raw beat when loop display position wraps", () => {
    const loop = { enabled: true, startBeat: 0, endBeat: 4 };
    configurePositionBus(clock, 120, loop, true);
    reanchor(0, 3.9, 120);
    resyncSchedule(clock);
    clock.advance(0.3);

    expect(getPositionBeats()).toBeCloseTo(0.5, 10);
    expect(getRawSchedulerBeat(clock.now())).toBeCloseTo(4.5, 10);

    const anchorAfterDisplayWrap = getTimelineAnchor();
    resyncPosition();

    expect(getTimelineAnchor()).toEqual(anchorAfterDisplayWrap);
    expect(getRawSchedulerBeat(clock.now())).toBeCloseTo(4.5, 10);
  });

  it("resyncs visibility without rewinding lookahead or duplicating a loop bump", () => {
    const generationBefore = currentGeneration();
    reanchor(0, 3.9, 120);
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 4 },
    });
    resyncSchedule(clock);

    const generationAfterLookahead = currentGeneration();
    const segmentsAfterLookahead = segments.length;
    expect(generationAfterLookahead).toBe(generationBefore + 1);

    resyncScheduleAt(clock.now(), clock, "visibility");

    expect(currentGeneration()).toBe(generationAfterLookahead);
    expect(segments).toHaveLength(segmentsAfterLookahead);
  });

  it("reuses stable cycle generations when producer lookahead is reproduced", () => {
    const generationBefore = currentGeneration();
    reanchor(0, 3.9, 120);
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 4 },
    });
    resyncSchedule(clock);
    const firstPass = segments.map(({ context }) => ({
      generation: context.generation,
      loopCycle: context.loopCycle,
    }));
    expect(firstPass).toEqual([
      { generation: generationBefore, loopCycle: 0 },
      { generation: generationBefore + 1, loopCycle: 1 },
    ]);
    segments = [];

    resyncScheduleAhead(clock.now(), clock);

    expect(
      segments.map(({ context }) => ({
        generation: context.generation,
        loopCycle: context.loopCycle,
      })),
    ).toEqual(firstPass);
    expect(currentGeneration()).toBe(generationBefore + 1);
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
