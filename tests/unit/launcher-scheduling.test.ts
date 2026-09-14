import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAudioPlayback,
  installClipScheduler,
  invalidateLauncherLookahead,
  invalidateLauncherPlayback,
} from "@/audio/clipScheduler";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import { engine } from "@/audio/engine";
import { getOrCreateInstrument } from "@/audio/instruments/hosting";
import {
  clearProducers,
  resyncScheduleAhead,
  resyncSchedule,
  startScheduler,
  stopScheduler,
} from "@/audio/scheduler";
import { reanchor } from "@/audio/timeline";
import { currentGeneration } from "@/audio/playbackSession";
import { scheduleDedupe } from "@/audio/scheduleDedupe";
import { registerVoice } from "@/audio/voiceManager";
import { useLauncherStore } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import type { Step } from "@/model/note";
import { createFakeAudioContext, type FakeAudioContext } from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

vi.mock("@/audio/instruments/hosting", () => ({
  getOrCreateInstrument: vi.fn(),
}));

function oneHitPattern(): Step[][] {
  const steps = Array.from({ length: 8 }, () =>
    Array.from({ length: 16 }, () => ({ on: false, velocity: 0.8, micro: 0 })),
  );
  const firstRow = steps[0];
  if (!firstRow) throw new Error("fixture must contain a first row");
  firstRow[0] = { on: true, velocity: 1, micro: 0 };
  return steps;
}

describe("launcher scheduling phase origin", () => {
  let context: FakeAudioContext;
  let clock: ManualAudioClock;
  let removeProducer: (() => void) | null;
  const trigger = vi.fn<(row: number, velocity: number, when: number) => void>();

  beforeEach(() => {
    stopScheduler();
    clearProducers();
    clearAudioPlayback();
    useLauncherStore.getState().clear();
    trigger.mockReset();
    removeProducer = null;

    context = createFakeAudioContext();
    clock = createManualClock();
    engine.ctx = context.asAudioContext();
    engine.bus = context.createGain();
    engine.master = context.createGain();
    useTransportStore.setState({
      isPlaying: true,
      isRecording: false,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      metronomeOn: false,
    });

    const project = makeProject({
      tracks: [
        {
          id: "drums",
          type: "drum",
          clips: [
            {
              id: "launcher-clip",
              type: "pattern",
              lengthBeats: 4,
              steps: oneHitPattern(),
            },
          ],
        },
      ],
    });
    const drumTrack = project.tracks.find((track) => track.id === "drums");
    if (!drumTrack) throw new Error("fixture must contain the drum track");
    drumTrack.timelineClips = [];
    useProjectStore.setState({ project });

    vi.mocked(getOrCreateInstrument).mockReturnValue({
      kind: "drumSampler",
      impl: {
        output: context.createGain(),
        trigger,
        load: async () => undefined,
        dispose: () => undefined,
        voices: [],
      },
    });
    removeProducer = installClipScheduler();
  });

  afterEach(() => {
    removeProducer?.();
    stopScheduler();
    clearProducers();
    clearAudioPlayback();
    useLauncherStore.getState().clear();
    engine.ctx = null;
    engine.bus = null;
    engine.master = null;
  });

  it("repeats relative to launchedAtBeat instead of the global beat grid", () => {
    useLauncherStore.getState().setActive("drums", {
      clipId: "launcher-clip",
      launchedAtBeat: 2,
      launchId: "launch-a",
    });
    reanchor(0, 5.9, 120);

    resyncSchedule(clock);

    expect(trigger).toHaveBeenCalledTimes(1);
    expect(trigger.mock.calls[0]?.[2]).toBeCloseTo(0.05, 8);
  });

  it("schedules launchAt === loopEnd exactly once and commits only at audible time", () => {
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 4 },
    });
    useLauncherStore.getState().setPending("drums", {
      trackId: "drums",
      clipId: "launcher-clip",
      launchAtBeat: 4,
      launchId: "launch-boundary",
    });
    reanchor(0, 3.9, 120);

    resyncSchedule(clock);

    expect(useLauncherStore.getState().active.drums).toBeUndefined();
    expect(useLauncherStore.getState().pending.drums).toMatchObject({
      clipId: "launcher-clip",
      launchId: "launch-boundary",
    });
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(trigger.mock.calls[0]?.[2]).toBeCloseTo(0.05, 8);

    context.advance(0.05);
    clock.advance(0.05);
    resyncScheduleAhead(clock.now(), clock);

    expect(useLauncherStore.getState().active.drums).toEqual({
      clipId: "launcher-clip",
      launchedAtBeat: 4,
      launchId: "launch-boundary",
    });
    expect(useLauncherStore.getState().pending.drums).toBeNull();
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it("keeps launcher phase unwrapped across a shorter transport loop", () => {
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 1 },
    });
    useLauncherStore.getState().setActive("drums", {
      clipId: "launcher-clip",
      launchedAtBeat: 0,
      launchId: "phase-through-loop",
    });
    reanchor(0, 0, 120);
    startScheduler(clock);
    resyncScheduleAhead(0, clock);

    for (let tick = 0; tick < 84; tick += 1) {
      context.advance(0.025);
      clock.advance(0.025);
    }

    // Four-beat launcher phase: raw beats 0 and 4, not every 1-beat transport wrap.
    expect(trigger).toHaveBeenCalledTimes(2);
  });

  it("uses launchId to distinguish relaunches of the same clip", () => {
    reanchor(0, 0, 120);
    useLauncherStore.getState().setActive("drums", {
      clipId: "launcher-clip",
      launchedAtBeat: 0,
      launchId: "launch-a",
    });
    resyncSchedule(clock);

    useLauncherStore.getState().setActive("drums", {
      clipId: "launcher-clip",
      launchedAtBeat: 0,
      launchId: "launch-b",
    });
    resyncSchedule(clock);

    expect(trigger).toHaveBeenCalledTimes(2);
  });

  it("invalidates only the target track for an immediate switch", () => {
    const targetSource = context.createBufferSource();
    const targetGain = context.createGain();
    targetSource.connect(targetGain);
    registerVoice({
      source: targetSource,
      gain: targetGain,
      owner: { kind: "audio-clip", trackId: "drums" },
      startsAt: 0,
      endsAt: 10,
    });
    targetSource.start(0);
    const otherSource = context.createBufferSource();
    const otherGain = context.createGain();
    otherSource.connect(otherGain);
    registerVoice({
      source: otherSource,
      gain: otherGain,
      owner: { kind: "audio-clip", trackId: "other" },
      startsAt: 0,
      endsAt: 10,
    });
    otherSource.start(0);
    const generationBefore = currentGeneration();
    scheduleDedupe.reserve(
      {
        generation: generationBefore,
        source: "launcher",
        owner: "launch-a",
        event: "step:0",
        track: "drums",
      },
      1,
    );
    scheduleDedupe.reserve(
      {
        generation: generationBefore,
        source: "launcher",
        owner: "other-launch",
        event: "step:0",
        track: "other",
      },
      1,
    );
    scheduleDedupe.reserve(
      {
        generation: generationBefore,
        source: "metronome",
        owner: "transport",
        event: "beat:0",
      },
      1,
    );

    invalidateLauncherPlayback(["drums"]);

    expect(currentGeneration()).toBe(generationBefore);
    expect(scheduleDedupe.sizeForTrack("drums")).toBe(0);
    expect(scheduleDedupe.sizeForTrack("other")).toBe(1);
    expect(scheduleDedupe.size).toBe(2);
    expect(context.bufferSources[0]?.stopCalls.at(-1)?.when).toBeCloseTo(0.012, 8);
    expect(context.bufferSources[1]?.stopCalls).toHaveLength(0);
    context.bufferSources[0]?.finish();
    context.bufferSources[1]?.finish();
  });

  it("replaces a pending launch without cutting an audible tail or another track", () => {
    const audibleTail = context.createBufferSource();
    const audibleGain = context.createGain();
    audibleTail.connect(audibleGain);
    registerVoice({
      source: audibleTail,
      gain: audibleGain,
      owner: { kind: "audio-clip", trackId: "drums" },
      startsAt: 0,
      endsAt: 10,
    });
    audibleTail.start(0);

    const obsoleteFuture = context.createBufferSource();
    const obsoleteGain = context.createGain();
    obsoleteFuture.connect(obsoleteGain);
    registerVoice({
      source: obsoleteFuture,
      gain: obsoleteGain,
      owner: { kind: "audio-clip", trackId: "drums" },
      startsAt: 2,
      endsAt: 4,
    });
    obsoleteFuture.start(2);

    const otherFuture = context.createBufferSource();
    const otherGain = context.createGain();
    otherFuture.connect(otherGain);
    registerVoice({
      source: otherFuture,
      gain: otherGain,
      owner: { kind: "audio-clip", trackId: "other" },
      startsAt: 2,
      endsAt: 4,
    });
    otherFuture.start(2);

    const generation = currentGeneration();
    scheduleDedupe.reserve(
      {
        generation,
        source: "launcher",
        owner: "audible-tail",
        event: "past",
        track: "drums",
      },
      0.5,
    );
    scheduleDedupe.reserve(
      {
        generation,
        source: "launcher",
        owner: "obsolete",
        event: "future",
        track: "drums",
      },
      2,
    );
    scheduleDedupe.reserve(
      {
        generation,
        source: "launcher",
        owner: "other",
        event: "future",
        track: "other",
      },
      2,
    );

    context.advance(1);
    invalidateLauncherLookahead("drums", 2);

    expect(context.bufferSources[0]?.stopCalls).toHaveLength(0);
    expect(context.bufferSources[1]?.stopCalls).toHaveLength(1);
    expect(context.bufferSources[2]?.stopCalls).toHaveLength(0);
    expect(scheduleDedupe.sizeForTrack("drums")).toBe(1);
    expect(scheduleDedupe.sizeForTrack("other")).toBe(1);
  });
});
