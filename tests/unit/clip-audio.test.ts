import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAudioPlayback,
  installClipScheduler,
  invalidateLauncherLookahead,
} from "@/audio/clipScheduler";
import {
  clipEnvelopeGainAt,
  computeAudioClipWindow,
  computeClipFadeDurations,
  MIN_CLIP_EDGE_FADE_SECONDS,
} from "@/audio/clipPlaybackMath";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import { seek } from "@/audio/positionBus";
import { engine } from "@/audio/engine";
import { clearProducers, resyncSchedule, startScheduler, stopScheduler } from "@/audio/scheduler";
import { getOrCreateTrackNode } from "@/audio/tracks/trackGraph";
import { getDecodedSample, getDecodedSampleSync } from "@/storage/opfs";
import { useLauncherStore } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import type { TrackNode } from "@/audio/tracks/trackGraph";
import {
  createFakeAudioContext,
  type FakeAudioBufferSourceNode,
  type FakeAudioContext,
  type FakeGainNode,
} from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

vi.mock("@/audio/instruments/hosting", () => ({
  getOrCreateInstrument: vi.fn(() => null),
}));

vi.mock("@/audio/tracks/trackGraph", () => ({
  getOrCreateTrackNode: vi.fn(),
}));

vi.mock("@/storage/opfs", () => ({
  getDecodedSample: vi.fn(),
  getDecodedSampleSync: vi.fn(),
}));

function sourceGain(
  context: FakeAudioContext,
  source: FakeAudioBufferSourceNode,
): FakeGainNode {
  const connection = context.connectionCalls.find(
    (candidate) => candidate.fromId === source.id,
  );
  const gain = context.gains.find((candidate) => candidate.id === connection?.toId);
  if (!gain) throw new Error("audio clip source is not connected to a voice gain");
  return gain;
}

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
      preFaderTap: context.createGain(),
      gain: context.createGain(),
      pan: context.createStereoPanner(),
      postFaderTap: context.createGain(),
      output: context.createGain(),
      meter: context.createAnalyser(),
    };
    vi.mocked(getOrCreateTrackNode).mockReturnValue(node);
    const buffer = context.createBuffer(
      1,
      context.sampleRate * 10,
      context.sampleRate,
    );
    vi.mocked(getDecodedSampleSync).mockReturnValue(buffer);
    vi.mocked(getDecodedSample).mockResolvedValue(buffer);
    useLauncherStore.getState().clear();
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      metronomeOn: false,
    });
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
    seek(positionBeats);
    resyncSchedule(clock);
    removeClipProducer = installClipScheduler();
    startScheduler(clock);
    useTransportStore.getState().play();
    resyncSchedule(clock);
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

    expect(getDecodedSampleSync).toHaveBeenCalledWith("sample");
    expect(getDecodedSample).not.toHaveBeenCalled();
    const source = context.bufferSources[0];
    expect(source).toBeDefined();
    expect(source?.startCalls).toHaveLength(1);
    expect(source?.startCalls[0]?.offset).toBeCloseTo(0.5, 8);
    expect(source?.startCalls[0]?.duration).toBeCloseTo(1, 8);
  });

  it("warms a cache miss but never schedules from the Promise continuation", async () => {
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
    vi.mocked(getDecodedSampleSync).mockReturnValue(null);
    vi.mocked(getDecodedSample).mockReturnValue(delayedSample);

    await scheduleOnce();
    expect(getDecodedSample).toHaveBeenCalledWith("delayed-sample");
    expect(context.bufferSources).toHaveLength(0);

    if (!resolveSample) throw new Error("sample resolver was not installed");
    const buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
    resolveSample(buffer);
    await flushSampleResolution();
    expect(context.bufferSources).toHaveLength(0);

    // Only a subsequent scheduling window may consume the now-warm cache.
    vi.mocked(getDecodedSampleSync).mockReturnValue(buffer);
    context.advance(0.025);
    clock.advance(0.025);
    expect(context.bufferSources).toHaveLength(1);
  });

  it("compensates offset when playback begins inside a clip", async () => {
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

  it("keeps start offset and duration in buffer seconds under varispeed", async () => {
    useProjectStore.setState({
      project: makeProject({
        bpm: 120,
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "pitched",
                type: "audio",
                sampleId: "sample",
                offsetBeats: 1,
                lengthBeats: 2,
                pitchSemitones: 12,
              },
            ],
          },
        ],
      }),
    });

    await scheduleOnce();

    const source = context.bufferSources[0];
    expect(source?.playbackRate.calls).toContainEqual({
      method: "setValueAtTime",
      value: 2,
      time: 0,
    });
    expect(source?.startCalls[0]?.offset).toBeCloseTo(0.5, 8);
    expect(source?.startCalls[0]?.duration).toBeCloseTo(1, 8);
    expect(source?.stopCalls[0]?.when).toBeCloseTo(0.5, 8);
  });

  it("clamps the source region to the decoded buffer and rejects exhausted offsets", async () => {
    const oneSecondBuffer = context.createBuffer(
      1,
      context.sampleRate,
      context.sampleRate,
    );
    vi.mocked(getDecodedSampleSync).mockReturnValue(oneSecondBuffer);
    useProjectStore.setState({
      project: makeProject({
        bpm: 120,
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "bounded",
                type: "audio",
                sampleId: "sample",
                offsetBeats: 1,
                lengthBeats: 4,
              },
              {
                id: "exhausted",
                type: "audio",
                sampleId: "sample",
                offsetBeats: 2,
                lengthBeats: 1,
              },
            ],
          },
        ],
      }),
    });

    await scheduleOnce();

    expect(context.bufferSources).toHaveLength(1);
    expect(context.bufferSources[0]?.startCalls[0]?.offset).toBeCloseTo(0.5, 8);
    expect(context.bufferSources[0]?.startCalls[0]?.duration).toBeCloseTo(0.5, 8);
    expect(context.bufferSources[0]?.stopCalls[0]?.when).toBeCloseTo(0.5, 8);
  });

  it("hard-stops a slow source at the transport loop boundary", async () => {
    useProjectStore.setState({
      project: makeProject({
        bpm: 120,
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "slow",
                type: "audio",
                sampleId: "sample",
                lengthBeats: 4,
                pitchSemitones: -12,
              },
            ],
          },
        ],
      }),
    });
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 0.5 },
    });

    await scheduleOnce();

    const source = context.bufferSources[0];
    expect(source?.playbackRate.calls.at(-1)?.value).toBeCloseTo(0.5, 8);
    // 250ms until loop end consumes 125ms from a source playing at half speed.
    expect(source?.startCalls[0]?.duration).toBeCloseTo(0.125, 8);
    expect(source?.stopCalls[0]?.when).toBeCloseTo(0.25, 8);
  });

  it("creates independent voices for overlapping clips that share a sample", async () => {
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: ["one", "two", "three"].map((id) => ({
              id,
              type: "audio" as const,
              sampleId: "shared",
              lengthBeats: 2,
            })),
          },
        ],
      }),
    });

    await scheduleOnce();

    expect(context.bufferSources).toHaveLength(3);
    expect(context.bufferSources.every((source) => source.stopCalls.length === 1)).toBe(true);
  });

  it("ends the old launcher audio exactly where a quantized replacement starts", async () => {
    const project = makeProject({
      bpm: 120,
      tracks: [
        {
          id: "audio-track",
          type: "audio",
          clips: [
            {
              id: "old-audio",
              type: "audio",
              sampleId: "sample",
              lengthBeats: 8,
            },
            {
              id: "new-audio",
              type: "audio",
              sampleId: "sample",
              lengthBeats: 4,
            },
          ],
        },
      ],
    });
    const track = project.tracks.find((candidate) => candidate.id === "audio-track");
    if (!track) throw new Error("expected the launcher track fixture");
    track.timelineClips = [];
    useProjectStore.setState({ project });
    useLauncherStore.getState().setActive("audio-track", {
      clipId: "old-audio",
      launchedAtBeat: 0,
      launchId: "old-launch",
    });
    useLauncherStore.getState().setPending("audio-track", {
      trackId: "audio-track",
      clipId: "new-audio",
      launchAtBeat: 0.2,
      launchId: "new-launch",
    });

    await scheduleOnce();

    expect(context.bufferSources).toHaveLength(2);
    const oldSource = context.bufferSources[0];
    const newSource = context.bufferSources[1];
    expect(oldSource?.stopCalls.at(-1)?.when).toBeCloseTo(0.1, 8);
    expect(newSource?.startCalls[0]?.when).toBeCloseTo(0.1, 8);
    if (!oldSource) throw new Error("expected old launcher audio");
    expect(sourceGain(context, oldSource).gain.calls.at(-1)).toEqual({
      method: "linearRampToValueAtTime",
      value: 0,
      time: 0.1,
    });
  });

  it("ends launcher audio at a pending quantized stop boundary", async () => {
    const project = makeProject({
      bpm: 120,
      tracks: [
        {
          id: "audio-track",
          type: "audio",
          clips: [
            {
              id: "old-audio",
              type: "audio",
              sampleId: "sample",
              lengthBeats: 8,
            },
          ],
        },
      ],
    });
    const track = project.tracks.find((candidate) => candidate.id === "audio-track");
    if (!track) throw new Error("expected the launcher track fixture");
    track.timelineClips = [];
    useProjectStore.setState({ project });
    useLauncherStore.getState().setActive("audio-track", {
      clipId: "old-audio",
      launchedAtBeat: 0,
      launchId: "old-launch",
    });
    useLauncherStore.getState().setPending("audio-track", {
      trackId: "audio-track",
      clipId: null,
      launchAtBeat: 0.2,
      launchId: "stop-launch",
    });

    await scheduleOnce();

    expect(context.bufferSources).toHaveLength(1);
    expect(context.bufferSources[0]?.stopCalls.at(-1)?.when).toBeCloseTo(0.1, 8);
  });

  it("retrofits a queued boundary onto launcher audio that is already sounding", async () => {
    const project = makeProject({
      bpm: 120,
      tracks: [
        {
          id: "audio-track",
          type: "audio",
          clips: [
            {
              id: "old-audio",
              type: "audio",
              sampleId: "sample",
              lengthBeats: 8,
            },
          ],
        },
      ],
    });
    const track = project.tracks.find((candidate) => candidate.id === "audio-track");
    if (!track) throw new Error("expected the launcher track fixture");
    track.timelineClips = [];
    useProjectStore.setState({ project });
    useLauncherStore.getState().setActive("audio-track", {
      clipId: "old-audio",
      launchedAtBeat: 0,
      launchId: "old-launch",
    });
    await scheduleOnce();
    const oldSource = context.bufferSources[0];
    if (!oldSource) throw new Error("expected old launcher audio");
    expect(oldSource.stopCalls.at(-1)?.when).toBeCloseTo(4, 8);

    invalidateLauncherLookahead("audio-track", 0.5);

    expect(oldSource.stopCalls.at(-1)?.when).toBeCloseTo(0.5, 8);
    const gainCalls = sourceGain(context, oldSource).gain.calls;
    expect(gainCalls).toContainEqual({
      method: "cancelAndHoldAtTime",
      time: 0.495,
    });
    expect(gainCalls.at(-1)).toEqual({
      method: "linearRampToValueAtTime",
      value: 0,
      time: 0.5,
    });
  });

  it("scales overlapping fades and preserves fade phase on a mid-clip seek", async () => {
    useProjectStore.setState({
      project: makeProject({
        bpm: 120,
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "faded",
                type: "audio",
                sampleId: "sample",
                lengthBeats: 4,
                fadeInBeats: 2,
                fadeOutBeats: 4,
                gainDb: -6,
              },
            ],
          },
        ],
      }),
    });

    await scheduleOnce(1);

    const source = context.bufferSources[0];
    if (!source) throw new Error("expected a scheduled source");
    const gain = sourceGain(context, source);
    const ramps = gain.gain.calls.filter(
      (call) => call.method === "linearRampToValueAtTime",
    );
    const firstRamp = ramps[0];
    expect(firstRamp?.time).toBeCloseTo(MIN_CLIP_EDGE_FADE_SECONDS, 8);
    // The clip is already inside its fade. A seek must not restart from phase zero.
    expect(firstRamp?.value).toBeGreaterThan(0.16);
    expect(ramps.at(-1)).toMatchObject({ value: 0, time: 1.5 });

    const fades = computeClipFadeDurations(2, 4, 120, 2);
    expect(fades.fadeInSeconds).toBeCloseTo(2 / 3, 8);
    expect(fades.fadeOutSeconds).toBeCloseTo(4 / 3, 8);
    expect(clipEnvelopeGainAt(2 / 3, 2, fades)).toBeCloseTo(1, 8);
  });

  it("applies a five millisecond click-safe edge ramp even with zero model fades", async () => {
    useProjectStore.setState({
      project: makeProject({
        bpm: 120,
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              {
                id: "edge-smoothed",
                type: "audio",
                sampleId: "sample",
                lengthBeats: 2,
              },
            ],
          },
        ],
      }),
    });

    await scheduleOnce();

    const source = context.bufferSources[0];
    if (!source) throw new Error("expected a scheduled source");
    const gain = sourceGain(context, source);
    expect(gain.gain.calls).toContainEqual({
      method: "linearRampToValueAtTime",
      value: 1,
      time: MIN_CLIP_EDGE_FADE_SECONDS,
    });
    expect(gain.gain.calls.at(-1)).toEqual({
      method: "linearRampToValueAtTime",
      value: 0,
      time: 1,
    });
  });
});

describe("audio clip scheduling math", () => {
  it("compensates a late context clock without dividing buffer units by rate", () => {
    const result = computeAudioClipWindow({
      bpm: 120,
      clipLengthBeats: 4,
      clipOffsetBeats: 0.5,
      pitchSemitones: 12,
      windowLocalFromBeat: 1,
      windowLocalToBeat: 2,
      windowStartCtxTime: 10,
      nowCtxTime: 10.125,
      bufferDurationSeconds: 10,
    });

    expect(result).not.toBeNull();
    expect(result?.startsAt).toBe(10.125);
    expect(result?.sourceOffsetSeconds).toBeCloseTo(1.5, 8);
    expect(result?.sourceDurationSeconds).toBeCloseTo(0.75, 8);
    expect(result?.endsAt).toBeCloseTo(10.5, 8);
  });

  it("scales fade beat durations into pitched audible time", () => {
    const fades = computeClipFadeDurations(1, 1, 120, 1, 2);
    expect(fades.fadeInSeconds).toBeCloseTo(0.25, 8);
    expect(fades.fadeOutSeconds).toBeCloseTo(0.25, 8);
  });

  it("treats a +12 clip as finished halfway through its timeline length", () => {
    expect(
      computeAudioClipWindow({
        bpm: 120,
        clipLengthBeats: 2,
        clipOffsetBeats: 0,
        pitchSemitones: 12,
        windowLocalFromBeat: 1,
        windowLocalToBeat: 1.1,
        windowStartCtxTime: 0.5,
        nowCtxTime: 0.5,
        bufferDurationSeconds: 10,
      }),
    ).toBeNull();
  });

  it("returns null when lateness has consumed the requesting window", () => {
    expect(
      computeAudioClipWindow({
        bpm: 120,
        clipLengthBeats: 4,
        clipOffsetBeats: 0,
        pitchSemitones: 0,
        windowLocalFromBeat: 1,
        windowLocalToBeat: 1.1,
        windowStartCtxTime: 0,
        nowCtxTime: 0.1,
        bufferDurationSeconds: 10,
      }),
    ).toBeNull();
  });
});
