import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_INPUT_CONSTRAINTS,
  AudioRecordingController,
  getRecordingProjectTarget,
  placeRecordedAudioClip,
  type AudioRecordingDependencies,
  type RecorderNodeLike,
} from "@/audio/recording";
import type { RecorderWorkletCommand, RecorderWorkletMessage } from "@/audio/recording/types";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { resetRecordingRuntime, useRecordingStore } from "@/state/recordingStore";
import { makeProject } from "../helpers/makeProject";

class RecorderPortStub {
  onmessage: ((event: MessageEvent<RecorderWorkletMessage>) => void) | null = null;
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null = null;
  readonly commands: RecorderWorkletCommand[] = [];
  sessionId = "";
  framesOnStop = 48_000;
  respondToStop = true;

  postMessage(command: RecorderWorkletCommand): void {
    this.commands.push(command);
    if (command.type === "begin") {
      this.sessionId = command.sessionId;
      return;
    }
    if (command.type !== "stop") return;
    if (!this.respondToStop) return;
    this.emit({
      type: "chunk",
      sessionId: "stale-take",
      channels: [new Float32Array([99])],
      frameCount: 1,
    });
    if (this.framesOnStop > 0) {
      this.emit({
        type: "chunk",
        sessionId: command.sessionId,
        channels: [new Float32Array(this.framesOnStop).fill(0.25)],
        frameCount: this.framesOnStop,
      });
    }
    this.emit({
      type: "stop-complete",
      sessionId: command.sessionId,
      requestId: command.requestId,
      totalFrames: this.framesOnStop,
    });
  }

  emit(message: RecorderWorkletMessage): void {
    this.onmessage?.({ data: message } as MessageEvent<RecorderWorkletMessage>);
  }
}

interface ScheduledTaskStub {
  readonly delayMs: number;
  readonly callback: () => void;
  cancelled: boolean;
  run(): void;
  cancel(): void;
}

interface ControllerHarness {
  readonly controller: AudioRecordingController;
  readonly deps: AudioRecordingDependencies;
  readonly port: RecorderPortStub;
  readonly tasks: ScheduledTaskStub[];
  readonly trackStop: ReturnType<typeof vi.fn>;
  readonly sourceDisconnect: ReturnType<typeof vi.fn>;
  readonly recorderDisconnect: ReturnType<typeof vi.fn>;
  readonly monitorDisconnect: ReturnType<typeof vi.fn>;
  readonly monitorSetValue: ReturnType<typeof vi.fn>;
  readonly monitorSetTarget: ReturnType<typeof vi.fn>;
  readonly getUserMedia: ReturnType<typeof vi.fn>;
  readonly encodeCapture: ReturnType<typeof vi.fn>;
  readonly storeCapture: ReturnType<typeof vi.fn>;
  readonly placeClip: ReturnType<typeof vi.fn>;
  readonly setRecordingIndicator: ReturnType<typeof vi.fn>;
  readonly beginMidiCapture: ReturnType<typeof vi.fn>;
  readonly stopMidiCapture: ReturnType<typeof vi.fn>;
  readonly cancelMidiCapture: ReturnType<typeof vi.fn>;
  readonly setMetronome: ReturnType<typeof vi.fn>;
  readonly playAt: ReturnType<typeof vi.fn>;
  readonly scheduleCountIn: ReturnType<typeof vi.fn>;
  readonly context: AudioContext;
}

function createHarness(overrides: Partial<AudioRecordingDependencies> = {}): ControllerHarness {
  const port = new RecorderPortStub();
  const tasks: ScheduledTaskStub[] = [];
  const trackStop = vi.fn();
  const sourceDisconnect = vi.fn();
  const recorderDisconnect = vi.fn();
  const monitorDisconnect = vi.fn();
  const monitorSetValue = vi.fn();
  const monitorSetTarget = vi.fn();
  const getUserMedia = vi.fn(
    async () =>
      ({
        getTracks: () => [{ stop: trackStop }],
      }) as unknown as MediaStream,
  );
  const encodeCapture = vi.fn(
    async () => new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" }),
  );
  const storeCapture = vi.fn(async () => "recorded-sample");
  const placeClip = vi.fn(() => ({ clipId: "recorded-clip", discardedReason: null }));
  const setRecordingIndicator = vi.fn();
  const beginMidiCapture = vi.fn(() => true);
  const stopMidiCapture = vi.fn();
  const cancelMidiCapture = vi.fn();
  const setMetronome = vi.fn();
  const playAt = vi.fn();
  const scheduleCountIn = vi.fn(() => []);
  const context = {
    currentTime: 0,
    sampleRate: 48_000,
    baseLatency: 0.01,
    outputLatency: 0.02,
  } as unknown as AudioContext;
  const destination = {} as AudioNode;
  const source = {
    connect: vi.fn((node: AudioNode) => node),
    disconnect: sourceDisconnect,
  };
  const recorder: RecorderNodeLike = {
    port,
    connect: vi.fn((node: AudioNode) => node),
    disconnect: recorderDisconnect,
  };
  const monitor = {
    gain: {
      setValueAtTime: monitorSetValue,
      setTargetAtTime: monitorSetTarget,
    },
    connect: vi.fn((node: AudioNode) => node),
    disconnect: monitorDisconnect,
  } as unknown as GainNode;

  const base: AudioRecordingDependencies = {
    capability: () => ({ supported: true, code: "supported", reason: null }),
    initEngine: vi.fn(async () => undefined),
    getContext: () => context,
    getDestination: () => destination,
    getUserMedia,
    loadWorklet: vi.fn(async () => undefined),
    createRecorderNode: () => recorder,
    createSourceNode: () => source,
    createMonitorGain: () => monitor,
    encodeCapture,
    storeCapture,
    targetSnapshot: () => ({
      projectId: "project",
      projectLoadRevision: 7,
      trackId: "audio-track",
      trackName: "보컬",
      bpm: 120,
      timeSig: [4, 4],
    }),
    placeClip,
    positionBeats: () => 4,
    transportSnapshot: () => ({
      isPlaying: false,
      metronomeOn: false,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
    }),
    setRecordingIndicator,
    recordingBeatAt: (ctxTime) => 4 + Math.max(0, ctxTime - 2.05) * 2,
    beginMidiCapture,
    stopMidiCapture,
    cancelMidiCapture,
    setMetronome,
    playAt,
    scheduleCountIn,
    scheduleTask: (callback, delayMs) => {
      const task: ScheduledTaskStub = {
        delayMs,
        callback,
        cancelled: false,
        run() {
          if (!this.cancelled) this.callback();
        },
        cancel() {
          this.cancelled = true;
        },
      };
      tasks.push(task);
      return task;
    },
    preferences: () => ({
      monitoring: false,
      manualLatencyMs: 20,
      countInBars: 1,
      forceMetronome: true,
    }),
    sessionId: () => "take-1",
    timestamp: () => Date.UTC(2026, 8, 14, 3, 4, 5),
  };
  const deps = { ...base, ...overrides };
  return {
    controller: new AudioRecordingController(deps),
    deps,
    port,
    tasks,
    trackStop,
    sourceDisconnect,
    recorderDisconnect,
    monitorDisconnect,
    monitorSetValue,
    monitorSetTarget,
    getUserMedia,
    encodeCapture,
    storeCapture,
    placeClip,
    setRecordingIndicator,
    beginMidiCapture,
    stopMidiCapture,
    cancelMidiCapture,
    setMetronome,
    playAt,
    scheduleCountIn,
    context,
  };
}

describe("AudioRecordingController", () => {
  beforeEach(() => {
    resetRecordingRuntime();
    useRecordingStore.setState({
      capability: { supported: true, code: "supported", reason: null },
      preferences: {
        monitoring: false,
        manualLatencyMs: 0,
        countInBars: 1,
        forceMetronome: true,
      },
    });
  });

  afterEach(() => {
    resetRecordingRuntime();
  });

  it("uses exact raw microphone constraints, future Worklet frame, count-in, and one finalization", async () => {
    const harness = createHarness();
    await expect(harness.controller.start({ trackId: "audio-track" })).resolves.toBe("take-1");

    expect(harness.getUserMedia).toHaveBeenCalledWith(AUDIO_INPUT_CONSTRAINTS);
    expect(AUDIO_INPUT_CONSTRAINTS).toEqual({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        latency: 0,
      },
      video: false,
    });
    expect(harness.port.commands[0]).toEqual({
      type: "begin",
      sessionId: "take-1",
      startFrame: 98_400,
    });
    expect(harness.scheduleCountIn).toHaveBeenCalledWith(
      expect.objectContaining({ bars: 1, timeSig: [4, 4], bpm: 120 }),
    );
    expect(harness.setMetronome).not.toHaveBeenCalled();
    expect(harness.monitorSetValue).toHaveBeenCalledWith(0, 0);
    expect(useRecordingStore.getState().phase).toBe("countIn");
    expect(harness.setRecordingIndicator).not.toHaveBeenCalled();
    expect(harness.beginMidiCapture).toHaveBeenCalledWith({
      startBeat: 4,
      captureStartBeat: 4,
      startContextTime: 2.05,
    });

    harness.tasks[0]?.run();
    expect(harness.setMetronome).toHaveBeenCalledWith(true);
    harness.tasks[1]?.run();
    expect(harness.playAt).toHaveBeenCalledWith(2.05, 4);
    expect(useRecordingStore.getState().phase).toBe("recording");
    expect(harness.setRecordingIndicator).toHaveBeenCalledWith(true);

    Object.assign(harness.context, { currentTime: 3 });
    const firstStop = harness.controller.stop();
    expect(harness.stopMidiCapture).toHaveBeenCalledWith(5.9);
    expect(harness.setRecordingIndicator).toHaveBeenLastCalledWith(false);
    const secondStop = harness.controller.stop();
    expect(secondStop).toBe(firstStop);
    const result = await firstStop;
    expect(result).toMatchObject({
      clipId: "recorded-clip",
      sampleId: "recorded-sample",
      frameCount: 48_000,
      sampleRate: 48_000,
      startBeat: 3.9,
      sourceOffsetBeats: 0,
      lengthBeats: 2,
      cancelled: false,
    });
    expect(harness.encodeCapture).toHaveBeenCalledOnce();
    expect(harness.storeCapture).toHaveBeenCalledWith(
      expect.any(Blob),
      "보컬-recording-2026-09-14T03-04-05.000Z.wav",
    );
    expect(harness.placeClip).toHaveBeenCalledOnce();
    expect(harness.trackStop).toHaveBeenCalledOnce();
    expect(harness.sourceDisconnect).toHaveBeenCalledOnce();
    expect(harness.recorderDisconnect).toHaveBeenCalledOnce();
    expect(harness.monitorDisconnect).toHaveBeenCalledOnce();
    expect(harness.setMetronome.mock.calls).toEqual([[true], [false]]);
    expect(harness.setRecordingIndicator.mock.calls).toEqual([[true], [false]]);
  });

  it("rejects unsupported environments and non-armed audio targets without requesting media", async () => {
    const unsupported = createHarness({
      capability: () => ({
        supported: false,
        code: "opfs-unavailable",
        reason: "OPFS unavailable",
      }),
    });
    await expect(unsupported.controller.start({ trackId: "audio-track" })).rejects.toThrow(
      "OPFS unavailable",
    );
    expect(unsupported.getUserMedia).not.toHaveBeenCalled();

    const invalidTarget = createHarness({ targetSnapshot: () => null });
    await expect(invalidTarget.controller.start({ trackId: "instrument-track" })).rejects.toThrow(
      "녹음 대기 상태",
    );
    expect(invalidTarget.getUserMedia).not.toHaveBeenCalled();
  });

  it("surfaces microphone permission denial and releases the recording indicator", async () => {
    const getUserMedia = vi.fn(async (): Promise<MediaStream> => {
      throw new DOMException("denied", "NotAllowedError");
    });
    const harness = createHarness({ getUserMedia });
    await expect(harness.controller.start({ trackId: "audio-track" })).rejects.toThrow("denied");
    expect(useRecordingStore.getState()).toMatchObject({
      phase: "error",
      error: expect.stringContaining("마이크 권한"),
    });
    expect(harness.setRecordingIndicator).not.toHaveBeenCalled();
    expect(harness.trackStop).not.toHaveBeenCalled();
  });

  it("cleans a partially constructed graph when node setup fails", async () => {
    const harness = createHarness({
      createRecorderNode: () => {
        throw new Error("worklet node construction failed");
      },
    });

    await expect(harness.controller.start({ trackId: "audio-track" })).rejects.toThrow(
      "worklet node construction failed",
    );
    expect(harness.sourceDisconnect).toHaveBeenCalledOnce();
    expect(harness.trackStop).toHaveBeenCalledOnce();
    expect(harness.setRecordingIndicator).not.toHaveBeenCalled();
  });

  it("stops safely during count-in without creating an empty WAV or clip", async () => {
    const harness = createHarness();
    harness.port.framesOnStop = 0;
    await harness.controller.start({ trackId: "audio-track" });
    const result = await harness.controller.stop();
    expect(result).toMatchObject({
      frameCount: 0,
      clipId: null,
      sampleId: null,
      cancelled: false,
      discardedReason: expect.stringContaining("오디오가 없어"),
    });
    expect(harness.encodeCapture).not.toHaveBeenCalled();
    expect(harness.storeCapture).not.toHaveBeenCalled();
    expect(harness.placeClip).not.toHaveBeenCalled();
    expect(harness.tasks.slice(0, 2).every((task) => task.cancelled)).toBe(true);
    expect(harness.setRecordingIndicator).not.toHaveBeenCalled();
  });

  it("cancels an in-flight encoder and never stores or places the take", async () => {
    let rejectEncoding: (reason: unknown) => void = () => undefined;
    const encodeCapture = vi.fn(
      (_capture, signal: AbortSignal) =>
        new Promise<Blob>((_resolve, reject) => {
          rejectEncoding = reject;
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("cancelled", "AbortError")),
            { once: true },
          );
        }),
    );
    const harness = createHarness({ encodeCapture });
    await harness.controller.start({ trackId: "audio-track" });
    const finalizing = harness.controller.stop();
    await vi.waitFor(() => expect(encodeCapture).toHaveBeenCalledOnce());
    const cancelling = harness.controller.cancel();
    rejectEncoding(new DOMException("cancelled", "AbortError"));
    await cancelling;
    await expect(finalizing).resolves.toMatchObject({ cancelled: true, clipId: null });
    expect(harness.storeCapture).not.toHaveBeenCalled();
    expect(harness.placeClip).not.toHaveBeenCalled();
    expect(harness.trackStop).toHaveBeenCalledOnce();
  });

  it("rejects a missing Worklet stop acknowledgement and releases every resource", async () => {
    const harness = createHarness();
    harness.port.respondToStop = false;
    await harness.controller.start({ trackId: "audio-track" });
    harness.tasks.at(-1)?.run();

    const finalizing = harness.controller.stop();
    await vi.waitFor(() =>
      expect(harness.port.commands.some((command) => command.type === "stop")).toBe(true),
    );
    harness.tasks.at(-1)?.run();
    await expect(finalizing).rejects.toThrow("응답 시간이 초과");
    expect(harness.trackStop).toHaveBeenCalledOnce();
    expect(harness.sourceDisconnect).toHaveBeenCalledOnce();
    expect(harness.recorderDisconnect).toHaveBeenCalledOnce();
    expect(harness.monitorDisconnect).toHaveBeenCalledOnce();
    expect(useRecordingStore.getState().phase).toBe("error");
  });

  it("smooths monitoring changes on the active singleton graph", async () => {
    const harness = createHarness();
    await harness.controller.start({ trackId: "audio-track" });
    harness.controller.updateMonitoring(true);
    expect(harness.monitorSetTarget).toHaveBeenCalledWith(1, 0, 0.01);
    await harness.controller.cancel();
  });

  it("keeps MIDI transport recording off through count-in and preserves a cancellation reason", async () => {
    const harness = createHarness();
    await harness.controller.start({ trackId: "audio-track" });
    expect(useRecordingStore.getState().phase).toBe("countIn");
    expect(harness.setRecordingIndicator).not.toHaveBeenCalled();

    await harness.controller.cancel("녹음 중 템포가 변경되어 테이크를 취소했습니다.");
    expect(harness.cancelMidiCapture).toHaveBeenCalledOnce();
    expect(harness.setRecordingIndicator).not.toHaveBeenCalled();
    expect(useRecordingStore.getState()).toMatchObject({
      phase: "idle",
      discardedReason: "녹음 중 템포가 변경되어 테이크를 취소했습니다.",
    });
  });

  it("provides an explicit count-in while playback and the regular metronome are off", async () => {
    const harness = createHarness({
      transportSnapshot: () => ({
        isPlaying: true,
        metronomeOn: false,
        loop: { enabled: false, startBeat: 0, endBeat: 16 },
      }),
      preferences: () => ({
        monitoring: false,
        manualLatencyMs: 0,
        countInBars: 2,
        forceMetronome: false,
      }),
    });
    await harness.controller.start({ trackId: "audio-track" });

    expect(harness.scheduleCountIn).toHaveBeenCalledWith(
      expect.objectContaining({ bars: 2, timeSig: [4, 4] }),
    );
    expect(harness.setMetronome).not.toHaveBeenCalled();
    harness.tasks.at(-1)?.run();
    expect(harness.playAt).not.toHaveBeenCalled();
    expect(harness.setRecordingIndicator).toHaveBeenCalledWith(true);
    await harness.controller.cancel();
  });

  it("crops leading latency into source offset when recording starts at beat zero", async () => {
    const harness = createHarness({ positionBeats: () => 0 });
    await harness.controller.start({ trackId: "audio-track" });
    harness.tasks.at(-1)?.run();
    const result = await harness.controller.stop();

    expect(harness.placeClip).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ startBeat: 0, sourceOffsetBeats: 0.1, lengthBeats: 1.9 }),
    );
    expect(result).toMatchObject({ startBeat: 0, sourceOffsetBeats: 0.1, lengthBeats: 1.9 });
  });
});

describe("recorded clip project guard", () => {
  beforeEach(() => {
    useHistoryStore.getState().clear();
  });

  it("places an OPFS sample on a still-armed audio track as one history action", () => {
    const project = makeProject({
      tracks: [
        {
          id: "audio-track",
          type: "audio",
          name: "Mic",
          mixer: { armed: true },
          clips: [],
        },
      ],
    });
    useProjectStore.getState().loadProject(project);
    const target = getRecordingProjectTarget("audio-track");
    if (!target) throw new Error("armed target was not found");

    const placement = placeRecordedAudioClip(target, {
      sampleId: "sample-hash",
      startBeat: 7.75,
      sourceOffsetBeats: 0.125,
      lengthBeats: 4,
    });
    expect(placement.discardedReason).toBeNull();
    expect(placement.clipId).not.toBeNull();
    expect(useProjectStore.getState().project.clips[placement.clipId!]).toMatchObject({
      type: "audio",
      trackId: "audio-track",
      sampleId: "sample-hash",
      startBeat: 7.75,
      offsetBeats: 0.125,
      lengthBeats: 4,
    });
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
    expect(useHistoryStore.getState().undoStack[0]?.label).toBe("오디오 녹음");
  });

  it("discards placement after project replacement or disarming", () => {
    const project = makeProject({
      id: "first",
      tracks: [{ id: "audio-track", type: "audio", mixer: { armed: true }, clips: [] }],
    });
    useProjectStore.getState().loadProject(project);
    const staleTarget = getRecordingProjectTarget("audio-track");
    if (!staleTarget) throw new Error("armed target was not found");
    useProjectStore.getState().loadProject({ ...project, id: "second" });
    expect(
      placeRecordedAudioClip(staleTarget, {
        sampleId: "sample",
        startBeat: 0,
        sourceOffsetBeats: 0,
        lengthBeats: 1,
      }),
    ).toMatchObject({ clipId: null, discardedReason: expect.stringContaining("프로젝트") });
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);

    const currentTarget = getRecordingProjectTarget("audio-track");
    if (!currentTarget) throw new Error("current armed target was not found");
    useProjectStore.getState().updateTrackMixer("audio-track", { armed: false });
    expect(
      placeRecordedAudioClip(currentTarget, {
        sampleId: "sample",
        startBeat: 0,
        sourceOffsetBeats: 0,
        lengthBeats: 1,
      }),
    ).toMatchObject({ clipId: null, discardedReason: expect.stringContaining("녹음 대기") });
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });
});
