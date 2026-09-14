import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAudioPlayback, installClipScheduler } from "@/audio/clipScheduler";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import { seek } from "@/audio/positionBus";
import { engine } from "@/audio/engine";
import { clearProducers, resyncSchedule, startScheduler, stopScheduler } from "@/audio/scheduler";
import { getOrCreateTrackNode } from "@/audio/tracks/trackGraph";
import { getDecodedSample } from "@/storage/opfs";
import { useLauncherStore } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import type { TrackNode } from "@/audio/tracks/trackGraph";
import { createFakeAudioContext, type FakeAudioContext } from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

vi.mock("@/audio/instruments/hosting", () => ({
  getOrCreateInstrument: vi.fn(() => null),
}));

vi.mock("@/audio/tracks/trackGraph", () => ({
  getOrCreateTrackNode: vi.fn(),
}));

vi.mock("@/storage/opfs", () => ({
  getDecodedSample: vi.fn(),
}));

describe("audio clip scheduling", () => {
  let context: FakeAudioContext;
  let clock: ManualAudioClock;
  let removeClipProducer: (() => void) | null;

  beforeEach(() => {
    stopScheduler();
    clearProducers();
    clearAudioPlayback();
    removeClipProducer = null;

    context = createFakeAudioContext();
    clock = createManualClock();
    engine.ctx = context.asAudioContext();
    engine.bus = context.createGain();
    engine.master = context.createGain();

    const input = context.createGain();
    const node: TrackNode = {
      input,
      gain: context.createGain(),
      pan: context.createStereoPanner(),
      output: context.createGain(),
      meter: context.createAnalyser(),
    };
    vi.mocked(getOrCreateTrackNode).mockReturnValue(node);
    vi.mocked(getDecodedSample).mockResolvedValue(
      context.createBuffer(1, context.sampleRate * 10, context.sampleRate),
    );
    useLauncherStore.getState().clear();
  });

  afterEach(() => {
    removeClipProducer?.();
    stopScheduler();
    clearProducers();
    clearAudioPlayback();
    engine.ctx = null;
    engine.bus = null;
    engine.master = null;
  });

  async function flushSampleResolution(): Promise<void> {
    await Promise.resolve();
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));
    await Promise.resolve();
  }

  async function scheduleOnce(positionBeats = 0): Promise<void> {
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      metronomeOn: false,
    });
    seek(positionBeats);
    resyncSchedule(clock);
    removeClipProducer = installClipScheduler();
    startScheduler(clock);
    useTransportStore.getState().play();
    context.advance(0.025);
    clock.advance(0.025);
    await flushSampleResolution();
  }

  it("passes clip offset and trimmed duration to start() in seconds", async () => {
    useProjectStore.setState({
      project: makeProject({
        bpm: 120,
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "audio-clip",
                type: "audio",
                sampleId: "sample",
                offsetBeats: 1,
                lengthBeats: 2,
              },
            ],
          },
        ],
      }),
    });

    await scheduleOnce();

    expect(getDecodedSample).toHaveBeenCalledWith("sample");
    const source = context.bufferSources[0];
    expect(source).toBeDefined();
    expect(source?.startCalls).toHaveLength(1);
    expect(source?.startCalls[0]?.offset).toBeCloseTo(0.5, 8);
    expect(source?.startCalls[0]?.duration).toBeCloseTo(1, 8);
  });

  it("reserves before decode and rejects a stale async continuation", async () => {
    useProjectStore.setState({
      project: makeProject({
        bpm: 120,
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "audio-clip",
                type: "audio",
                sampleId: "delayed-sample",
                lengthBeats: 2,
              },
            ],
          },
        ],
      }),
    });
    let resolveSample: ((buffer: AudioBuffer | null) => void) | undefined;
    const delayedSample = new Promise<AudioBuffer | null>((resolve) => {
      resolveSample = resolve;
    });
    vi.mocked(getDecodedSample).mockReturnValueOnce(delayedSample);
    const callsBefore = vi.mocked(getDecodedSample).mock.calls.length;

    await scheduleOnce();
    expect(getDecodedSample).toHaveBeenCalledTimes(callsBefore + 1);

    // Re-entering the same window must not launch another decode while reserved.
    resyncSchedule(clock);
    await flushSampleResolution();
    expect(getDecodedSample).toHaveBeenCalledTimes(callsBefore + 1);

    clearAudioPlayback();
    if (!resolveSample) throw new Error("sample resolver was not installed");
    resolveSample(context.createBuffer(1, context.sampleRate, context.sampleRate));
    await flushSampleResolution();

    expect(context.bufferSources).toHaveLength(0);
  });

  it.fails("known bug: compensates offset when playback begins inside a clip", async () => {
    useProjectStore.setState({
      project: makeProject({
        bpm: 120,
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "audio-clip",
                type: "audio",
                sampleId: "sample",
                offsetBeats: 0.5,
                lengthBeats: 4,
              },
            ],
          },
        ],
      }),
    });

    await scheduleOnce(1);

    const source = context.bufferSources[0];
    expect(source).toBeDefined();
    expect(source?.startCalls[0]?.when).toBeGreaterThanOrEqual(context.currentTime);
    expect(source?.startCalls[0]?.offset).toBeCloseTo(0.75, 8);
    expect(source?.startCalls[0]?.duration).toBeCloseTo(1.5, 8);
  });
});
