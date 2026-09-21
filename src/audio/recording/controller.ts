import { engine } from "@/audio/engine";
import { scheduleCountInMetronome, type ScheduledMetronomeClick } from "@/audio/metronome";
import { getPositionBeats } from "@/audio/positionBus";
import { getRawSchedulerBeat } from "@/audio/scheduler";
import { beginMidiRecording, cancelMidiRecording, stopMidiRecording } from "@/audio/midi";
import { encodeWavChannelsInWorker } from "@/audio/render/wavEncoder";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import {
  publishRecordingRuntime,
  resetRecordingRuntime,
  useRecordingStore,
} from "@/state/recordingStore";
import { useTransportStore, type LoopState } from "@/state/transportStore";
import { storeRecordedWav } from "@/storage/recordingStorage";
import { newId } from "@/lib/id";
import { secondsToBeats } from "@/model/time";
import { getAudioRecordingCapability } from "./capability";
import { Float32CaptureAssembler } from "./captureAssembler";
import {
  compensatedRecordingWindow,
  countInBeats,
  recordedLengthBeats,
  recordingStartContextTime,
} from "./math";
import { loadFloat32RecorderWorklet } from "./workletLoader";
import type {
  AudioRecordingCapability,
  AudioRecordingPreferences,
  AudioRecordingResult,
  CapturedAudio,
  RecorderWorkletCommand,
  RecorderWorkletMessage,
  StartAudioRecordingOptions,
} from "./types";
import { t } from "@/i18n";

export const AUDIO_INPUT_CONSTRAINTS = Object.freeze({
  audio: Object.freeze({
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    latency: 0,
  }),
  video: false,
}) satisfies MediaStreamConstraints;

const SETUP_LEAD_SECONDS = 0.05;
const FORCED_METRONOME_PREROLL_SECONDS = 0.15;
const WORKLET_RESPONSE_TIMEOUT_MS = 3_000;

interface RecorderPortLike {
  onmessage: ((event: MessageEvent<RecorderWorkletMessage>) => void) | null;
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: RecorderWorkletCommand): void;
}

export interface RecorderNodeLike {
  readonly port: RecorderPortLike;
  connect(destination: AudioNode): AudioNode;
  disconnect(): void;
}

export interface SourceNodeLike {
  connect(destination: AudioNode): AudioNode;
  disconnect(): void;
}

export interface RecordingProjectTargetSnapshot {
  readonly projectId: string;
  readonly projectLoadRevision: number;
  readonly trackId: string;
  readonly trackName: string;
  readonly bpm: number;
  readonly timeSig: readonly [number, number];
}

export interface RecordingPlacement {
  readonly clipId: string | null;
  readonly discardedReason: string | null;
}

interface TransportSnapshot {
  readonly isPlaying: boolean;
  readonly metronomeOn: boolean;
  readonly loop: LoopState;
}

interface ScheduledTask {
  cancel(): void;
}

export interface AudioRecordingDependencies {
  readonly capability: () => AudioRecordingCapability;
  readonly initEngine: () => Promise<void>;
  readonly getContext: () => AudioContext | null;
  readonly getDestination: () => AudioNode | null;
  readonly getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  readonly loadWorklet: (context: AudioContext) => Promise<void>;
  readonly createRecorderNode: (context: AudioContext) => RecorderNodeLike;
  readonly createSourceNode: (context: AudioContext, stream: MediaStream) => SourceNodeLike;
  readonly createMonitorGain: (context: AudioContext) => GainNode;
  readonly encodeCapture: (capture: CapturedAudio, signal: AbortSignal) => Promise<Blob>;
  readonly storeCapture: (wav: Blob, name: string) => Promise<string>;
  readonly targetSnapshot: (trackId: string) => RecordingProjectTargetSnapshot | null;
  readonly placeClip: (
    session: Readonly<RecordingProjectTargetSnapshot>,
    clip: {
      readonly sampleId: string;
      readonly startBeat: number;
      readonly sourceOffsetBeats: number;
      readonly lengthBeats: number;
    },
  ) => RecordingPlacement;
  readonly positionBeats: () => number;
  readonly transportSnapshot: () => TransportSnapshot;
  readonly setRecordingIndicator: (recording: boolean) => void;
  readonly recordingBeatAt?: (ctxTime: number) => number;
  readonly beginMidiCapture?: (options: {
    readonly startBeat: number;
    readonly captureStartBeat: number;
    readonly startContextTime: number;
  }) => boolean;
  readonly stopMidiCapture?: (captureStopBeat: number) => void;
  readonly cancelMidiCapture?: () => void;
  readonly setMetronome: (enabled: boolean) => void;
  readonly playAt: (ctxTime: number, beat: number) => void;
  readonly scheduleCountIn: (options: {
    readonly ctx: AudioContext;
    readonly destination: AudioNode;
    readonly startCtxTime: number;
    readonly bars: 1 | 2;
    readonly timeSig: readonly [number, number];
    readonly bpm: number;
    readonly sessionId: string;
  }) => ScheduledMetronomeClick[];
  readonly scheduleTask: (callback: () => void, delayMs: number) => ScheduledTask;
  readonly preferences: () => AudioRecordingPreferences;
  readonly sessionId: () => string;
  readonly timestamp: () => number;
}

interface PendingRequest {
  readonly kind: "flush" | "stop";
  readonly resolve: (totalFrames: number) => void;
  readonly reject: (reason: unknown) => void;
  readonly timeout: ScheduledTask;
}

interface ActiveSession extends RecordingProjectTargetSnapshot {
  readonly id: string;
  readonly preferencesAtStart: AudioRecordingPreferences;
  readonly setupDone: Promise<void>;
  readonly resolveSetup: () => void;
  readonly finalizationAbort: AbortController;
  readonly pendingRequests: Map<number, PendingRequest>;
  readonly countInClicks: ScheduledMetronomeClick[];
  stream: MediaStream | null;
  source: SourceNodeLike | null;
  recorder: RecorderNodeLike | null;
  monitor: GainNode | null;
  assembler: Float32CaptureAssembler | null;
  startTask: ScheduledTask | null;
  metronomeStartTask: ScheduledTask | null;
  recordStartCtxTime: number;
  recordStartBeat: number;
  originalMetronomeOn: boolean;
  wasPlaying: boolean;
  setupSettled: boolean;
  resourcesCleaned: boolean;
  recordingIndicatorActive: boolean;
  midiCaptureActive: boolean;
  metronomeOverrideActive: boolean;
  transportPlayInProgress: boolean;
  cancelRequested: boolean;
  cancelReason: string | null;
  stopRequested: boolean;
  finalizePromise: Promise<AudioRecordingResult> | null;
  nextRequestId: number;
}

function makeDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function abortError(): DOMException {
  return new DOMException("Audio recording was cancelled.", "AbortError");
}

function errorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === "NotAllowedError") {
    return t("recording.permissionDenied");
  }
  if (error instanceof DOMException && error.name === "NotFoundError") {
    return t("recording.noMicrophone");
  }
  return error instanceof Error ? error.message : t("recording.startFailed");
}

function safeDisconnect(node: { disconnect(): void } | null): void {
  try {
    node?.disconnect();
  } catch {
    // Nodes may already have been disconnected by an interruption path.
  }
}

function advanceThroughLoop(startBeat: number, deltaBeats: number, loop: LoopState): number {
  const next = Math.max(0, startBeat + Math.max(0, deltaBeats));
  const loopLength = loop.endBeat - loop.startBeat;
  if (
    !loop.enabled ||
    !Number.isFinite(loop.startBeat) ||
    !Number.isFinite(loop.endBeat) ||
    loopLength <= 0 ||
    next < loop.endBeat
  ) {
    return next;
  }
  return loop.startBeat + ((next - loop.endBeat) % loopLength);
}

function recordingName(trackName: string, timestamp: number): string {
  const safeTrack =
    trackName.trim().replaceAll(/[\\/:*?"<>|]/g, "-") || t("recording.fallbackTrackName");
  const iso = new Date(timestamp).toISOString().replaceAll(":", "-");
  return t("recording.fileName", { track: safeTrack, timestamp: iso });
}

export function getRecordingProjectTarget(trackId: string): RecordingProjectTargetSnapshot | null {
  const state = useProjectStore.getState();
  const track = state.project.tracks.find((candidate) => candidate.id === trackId);
  if (!track || track.type !== "audio" || !track.mixer.armed) return null;
  return {
    projectId: state.project.id,
    projectLoadRevision: state.projectLoadRevision,
    trackId,
    trackName: track.name,
    bpm: state.project.meta.bpm,
    timeSig: state.project.meta.timeSig,
  };
}

export function placeRecordedAudioClip(
  session: Readonly<RecordingProjectTargetSnapshot>,
  clip: {
    readonly sampleId: string;
    readonly startBeat: number;
    readonly sourceOffsetBeats: number;
    readonly lengthBeats: number;
  },
): RecordingPlacement {
  const state = useProjectStore.getState();
  if (
    state.project.id !== session.projectId ||
    state.projectLoadRevision !== session.projectLoadRevision
  ) {
    return {
      clipId: null,
      discardedReason: t("recording.discardedProjectChanged"),
    };
  }
  const track = state.project.tracks.find((candidate) => candidate.id === session.trackId);
  if (!track || track.type !== "audio" || !track.mixer.armed) {
    return {
      clipId: null,
      discardedReason: t("recording.discardedTrackUnavailable"),
    };
  }

  useHistoryStore.getState().pushBefore(t("history.audioRecording"));
  const clipId = state.addClip(track.id, "audio", clip.startBeat, clip.lengthBeats, {
    name: t("recording.clipName", { track: track.name }),
    sampleId: clip.sampleId,
    offsetBeats: clip.sourceOffsetBeats,
    gainDb: 0,
    fadeInBeats: 0,
    fadeOutBeats: 0,
    pitchSemitones: 0,
  });
  return useProjectStore.getState().project.clips[clipId]
    ? { clipId, discardedReason: null }
    : {
        clipId: null,
        discardedReason: t("recording.clipPlacementFailed"),
      };
}

function scheduleTask(callback: () => void, delayMs: number): ScheduledTask {
  const timer = globalThis.setTimeout(callback, Math.max(0, delayMs));
  return { cancel: () => globalThis.clearTimeout(timer) };
}

function defaultDependencies(): AudioRecordingDependencies {
  return {
    capability: getAudioRecordingCapability,
    initEngine: () => engine.init(),
    getContext: () => engine.ctx,
    getDestination: () => engine.bus,
    getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    loadWorklet: loadFloat32RecorderWorklet,
    createRecorderNode: (context) =>
      new AudioWorkletNode(context, "flowdaw-float32-recorder", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCountMode: "max",
      }),
    createSourceNode: (context, stream) => context.createMediaStreamSource(stream),
    createMonitorGain: (context) => context.createGain(),
    encodeCapture: (capture, signal) =>
      encodeWavChannelsInWorker(capture, {
        bitDepth: "32f",
        dither: false,
        requireWorker: true,
        signal,
      }),
    storeCapture: storeRecordedWav,
    targetSnapshot: getRecordingProjectTarget,
    placeClip: placeRecordedAudioClip,
    positionBeats: getPositionBeats,
    transportSnapshot: () => {
      const state = useTransportStore.getState();
      return {
        isPlaying: state.isPlaying,
        metronomeOn: state.metronomeOn,
        loop: { ...state.loop },
      };
    },
    setRecordingIndicator: (recording) => useTransportStore.getState().setRecording(recording),
    recordingBeatAt: (ctxTime) => getRawSchedulerBeat(ctxTime),
    beginMidiCapture: ({ startBeat, captureStartBeat, startContextTime }) =>
      beginMidiRecording(startBeat, captureStartBeat, startContextTime),
    stopMidiCapture: (captureStopBeat) => {
      stopMidiRecording(captureStopBeat);
    },
    cancelMidiCapture: () => {
      cancelMidiRecording();
    },
    setMetronome: (enabled) => useTransportStore.getState().setMetronome(enabled),
    playAt: (ctxTime, beat) => useTransportStore.getState().playAt(ctxTime, beat),
    scheduleCountIn: scheduleCountInMetronome,
    scheduleTask,
    preferences: () => useRecordingStore.getState().preferences,
    sessionId: newId,
    timestamp: Date.now,
  };
}

export class AudioRecordingController {
  private readonly deps: AudioRecordingDependencies;
  private active: ActiveSession | null = null;

  constructor(dependencies: AudioRecordingDependencies = defaultDependencies()) {
    this.deps = dependencies;
  }

  get activeSessionId(): string | null {
    return this.active?.id ?? null;
  }

  /** True only during the synchronous playAt command owned by count-in completion. */
  get isAnchoringTransport(): boolean {
    return this.active?.transportPlayInProgress === true;
  }

  async start(options: StartAudioRecordingOptions): Promise<string> {
    if (this.active) {
      throw new Error(t("recording.sessionActive"));
    }
    const capability = this.deps.capability();
    useRecordingStore.setState({ capability });
    if (!capability.supported) {
      const message = capability.reason ?? t("recording.environmentUnsupported");
      publishRecordingRuntime({ phase: "error", error: message });
      throw new Error(message);
    }

    const target = this.deps.targetSnapshot(options.trackId);
    if (!target) {
      const message = t("recording.selectArmedAudioTrack");
      publishRecordingRuntime({ phase: "error", error: message });
      throw new Error(message);
    }

    const transport = this.deps.transportSnapshot();
    const deferred = makeDeferred();
    const session: ActiveSession = {
      ...target,
      id: this.deps.sessionId(),
      preferencesAtStart: { ...this.deps.preferences() },
      originalMetronomeOn: transport.metronomeOn,
      wasPlaying: transport.isPlaying,
      setupDone: deferred.promise,
      resolveSetup: deferred.resolve,
      finalizationAbort: new AbortController(),
      pendingRequests: new Map(),
      countInClicks: [],
      stream: null,
      source: null,
      recorder: null,
      monitor: null,
      assembler: null,
      startTask: null,
      metronomeStartTask: null,
      recordStartCtxTime: 0,
      recordStartBeat: 0,
      setupSettled: false,
      resourcesCleaned: false,
      recordingIndicatorActive: false,
      midiCaptureActive: false,
      metronomeOverrideActive: false,
      transportPlayInProgress: false,
      cancelRequested: false,
      cancelReason: null,
      stopRequested: false,
      finalizePromise: null,
      nextRequestId: 1,
    };
    this.active = session;
    publishRecordingRuntime({
      phase: "requesting",
      sessionId: session.id,
      trackId: session.trackId,
      error: null,
      discardedReason: null,
      capturedFrames: 0,
    });

    try {
      await this.setup(session);
      if (session.cancelRequested) throw abortError();
      return session.id;
    } catch (error) {
      await this.failSetup(session, error);
      throw error;
    } finally {
      session.setupSettled = true;
      session.resolveSetup();
    }
  }

  stop(): Promise<AudioRecordingResult | null> {
    const session = this.active;
    if (!session) return Promise.resolve(null);
    session.stopRequested = true;
    this.stopMidiCapture(session);
    this.deactivateRecordingIndicator(session);
    if (session.finalizePromise) return session.finalizePromise;
    session.finalizePromise = this.finalize(session);
    return session.finalizePromise;
  }

  async cancel(reason = t("recording.cancelled")): Promise<void> {
    const session = this.active;
    if (!session) return;
    session.cancelRequested = true;
    session.cancelReason ??= reason;
    this.cancelMidiCapture(session);
    this.deactivateRecordingIndicator(session);
    session.finalizationAbort.abort();
    session.startTask?.cancel();
    session.startTask = null;
    session.metronomeStartTask?.cancel();
    session.metronomeStartTask = null;
    try {
      session.recorder?.port.postMessage({
        type: "cancel",
        sessionId: session.id,
      });
    } catch {
      // Cleanup below remains authoritative when the port is already closed.
    }
    this.rejectPending(session, abortError());

    if (!session.setupSettled) await session.setupDone;
    if (session.finalizePromise) {
      try {
        await session.finalizePromise;
      } catch {
        // Cancellation intentionally absorbs a concurrent finalization error.
      }
      return;
    }
    this.cleanupResources(session);
    if (this.active === session) this.active = null;
    resetRecordingRuntime(session.cancelReason);
  }

  updateMonitoring(enabled: boolean): void {
    const session = this.active;
    const context = this.deps.getContext();
    if (!session?.monitor || !context) return;
    session.monitor.gain.setTargetAtTime(enabled ? 1 : 0, context.currentTime, 0.01);
  }

  private async setup(session: ActiveSession): Promise<void> {
    await this.deps.initEngine();
    if (session.cancelRequested) throw abortError();
    const context = this.deps.getContext();
    const destination = this.deps.getDestination();
    if (!context || !destination) throw new Error(t("recording.engineNotReady"));

    await this.deps.loadWorklet(context);
    if (session.cancelRequested) throw abortError();
    const stream = await this.deps.getUserMedia(AUDIO_INPUT_CONSTRAINTS);
    session.stream = stream;
    if (session.cancelRequested) throw abortError();

    const source = this.deps.createSourceNode(context, stream);
    session.source = source;
    const recorder = this.deps.createRecorderNode(context);
    session.recorder = recorder;
    const monitor = this.deps.createMonitorGain(context);
    session.monitor = monitor;
    monitor.gain.setValueAtTime(session.preferencesAtStart.monitoring ? 1 : 0, context.currentTime);
    source.connect(recorder as unknown as AudioNode);
    recorder.connect(monitor);
    monitor.connect(destination);

    const transport = this.deps.transportSnapshot();
    session.wasPlaying = transport.isPlaying;
    session.originalMetronomeOn = transport.metronomeOn;
    const positionAtSchedule = this.deps.positionBeats();
    const countInStartCtxTime = context.currentTime + SETUP_LEAD_SECONDS;
    session.recordStartCtxTime = recordingStartContextTime({
      countInStartCtxTime,
      bars: session.preferencesAtStart.countInBars,
      timeSig: session.timeSig,
      bpm: session.bpm,
    });
    const preRollBeats = countInBeats(session.preferencesAtStart.countInBars, session.timeSig);
    session.recordStartBeat = session.wasPlaying
      ? advanceThroughLoop(
          positionAtSchedule,
          preRollBeats + secondsToBeats(SETUP_LEAD_SECONDS, session.bpm),
          transport.loop,
        )
      : positionAtSchedule;
    session.assembler = new Float32CaptureAssembler(session.id, context.sampleRate);
    this.attachPort(session);

    if (!session.wasPlaying || !session.originalMetronomeOn) {
      session.countInClicks.push(
        ...this.deps.scheduleCountIn({
          ctx: context,
          destination,
          startCtxTime: countInStartCtxTime,
          bars: session.preferencesAtStart.countInBars,
          timeSig: session.timeSig,
          bpm: session.bpm,
          sessionId: session.id,
        }),
      );
    }

    if (session.preferencesAtStart.forceMetronome && !session.originalMetronomeOn) {
      session.metronomeStartTask = this.deps.scheduleTask(
        () => {
          session.metronomeStartTask = null;
          if (this.active !== session || session.cancelRequested || session.stopRequested) return;
          this.deps.setMetronome(true);
          session.metronomeOverrideActive = true;
        },
        (session.recordStartCtxTime - context.currentTime - FORCED_METRONOME_PREROLL_SECONDS) *
          1_000,
      );
    }

    recorder.port.postMessage({
      type: "begin",
      sessionId: session.id,
      startFrame: Math.round(session.recordStartCtxTime * context.sampleRate),
    });
    if (!session.cancelRequested && !session.stopRequested && this.deps.beginMidiCapture) {
      const captureStartBeat =
        session.wasPlaying && this.deps.recordingBeatAt
          ? this.deps.recordingBeatAt(session.recordStartCtxTime)
          : session.recordStartBeat;
      session.midiCaptureActive = this.deps.beginMidiCapture({
        startBeat: session.recordStartBeat,
        captureStartBeat,
        startContextTime: session.recordStartCtxTime,
      });
    }
    publishRecordingRuntime({ phase: "countIn" });
    session.startTask = this.deps.scheduleTask(
      () => {
        session.startTask = null;
        if (this.active !== session || session.cancelRequested || session.stopRequested) return;
        if (
          session.preferencesAtStart.forceMetronome &&
          !session.originalMetronomeOn &&
          !session.metronomeOverrideActive
        ) {
          this.deps.setMetronome(true);
          session.metronomeOverrideActive = true;
        }
        if (!session.wasPlaying) {
          session.transportPlayInProgress = true;
          try {
            this.deps.playAt(session.recordStartCtxTime, session.recordStartBeat);
          } finally {
            session.transportPlayInProgress = false;
          }
        }
        this.deps.setRecordingIndicator(true);
        session.recordingIndicatorActive = true;
        publishRecordingRuntime({ phase: "recording" });
      },
      (session.recordStartCtxTime - context.currentTime) * 1_000,
    );
  }

  private attachPort(session: ActiveSession): void {
    const recorder = session.recorder;
    if (!recorder) return;
    recorder.port.onmessage = (event) => {
      const message = event.data;
      if (!message || message.sessionId !== session.id) return;
      if (message.type === "chunk") {
        if (session.assembler?.accept(message)) {
          publishRecordingRuntime({ capturedFrames: session.assembler.frameCount });
        }
        return;
      }
      const pending = session.pendingRequests.get(message.requestId);
      if (!pending) return;
      if (
        (message.type === "flush-complete" && pending.kind !== "flush") ||
        (message.type === "stop-complete" && pending.kind !== "stop")
      ) {
        return;
      }
      session.pendingRequests.delete(message.requestId);
      pending.timeout.cancel();
      pending.resolve(message.totalFrames);
    };
    recorder.port.onmessageerror = () => {
      this.rejectPending(session, new Error(t("recording.workletMessageFailed")));
    };
  }

  private requestWorklet(session: ActiveSession, kind: "flush" | "stop"): Promise<number> {
    const recorder = session.recorder;
    if (!recorder) return Promise.resolve(0);
    const requestId = session.nextRequestId;
    session.nextRequestId += 1;
    return new Promise<number>((resolve, reject) => {
      const timeout = this.deps.scheduleTask(() => {
        session.pendingRequests.delete(requestId);
        reject(new Error(t("recording.workletTimeout")));
      }, WORKLET_RESPONSE_TIMEOUT_MS);
      session.pendingRequests.set(requestId, { kind, resolve, reject, timeout });
      try {
        recorder.port.postMessage({ type: kind, sessionId: session.id, requestId });
      } catch (error) {
        session.pendingRequests.delete(requestId);
        timeout.cancel();
        reject(error);
      }
    });
  }

  private async finalize(session: ActiveSession): Promise<AudioRecordingResult> {
    await session.setupDone;
    if (session.stopRequested) {
      this.stopMidiCapture(session);
      this.deactivateRecordingIndicator(session);
    }
    if (session.cancelRequested || !session.recorder || !session.assembler) {
      this.cleanupResources(session);
      if (this.active === session) this.active = null;
      const reason = session.cancelReason ?? t("recording.cancelled");
      resetRecordingRuntime(reason);
      return this.emptyResult(session, true, reason);
    }

    publishRecordingRuntime({ phase: "finalizing", error: null });
    try {
      await this.requestWorklet(session, "stop");
      const capture = session.assembler.assemble();
      this.cleanupResources(session);

      if (capture.frameCount === 0 || capture.channels.length === 0) {
        const reason = t("recording.noCapturedAudio");
        if (this.active === session) this.active = null;
        resetRecordingRuntime(reason);
        return this.emptyResult(session, false, reason);
      }
      if (session.cancelRequested) throw abortError();

      const wav = await this.deps.encodeCapture(capture, session.finalizationAbort.signal);
      if (session.cancelRequested) throw abortError();
      const sampleId = await this.deps.storeCapture(
        wav,
        recordingName(session.trackName, this.deps.timestamp()),
      );
      if (session.cancelRequested) {
        const reason = session.cancelReason ?? t("recording.cancelledDuringSave");
        if (this.active === session) this.active = null;
        resetRecordingRuntime(reason);
        return {
          ...this.emptyResult(session, true, reason),
          sampleId,
          frameCount: capture.frameCount,
          sampleRate: capture.sampleRate,
        };
      }

      const context = this.deps.getContext();
      const outputLatency = context
        ? (context as AudioContext & { readonly outputLatency?: number }).outputLatency
        : 0;
      const recordedBeats = recordedLengthBeats(
        capture.frameCount,
        capture.sampleRate,
        session.bpm,
      );
      const window = compensatedRecordingWindow({
        capturedAtBeat: session.recordStartBeat,
        recordedBeats,
        bpm: session.bpm,
        baseLatency: context?.baseLatency,
        outputLatency,
        manualLatencyMs: session.preferencesAtStart.manualLatencyMs,
      });
      if (window.lengthBeats <= 0) {
        const reason = t("recording.noAudioAfterLatency");
        if (this.active === session) this.active = null;
        resetRecordingRuntime(reason);
        return {
          sessionId: session.id,
          trackId: session.trackId,
          clipId: null,
          sampleId,
          frameCount: capture.frameCount,
          sampleRate: capture.sampleRate,
          startBeat: window.startBeat,
          sourceOffsetBeats: window.sourceOffsetBeats,
          lengthBeats: 0,
          cancelled: false,
          discardedReason: reason,
        };
      }
      const placement = this.deps.placeClip(session, {
        sampleId,
        startBeat: window.startBeat,
        sourceOffsetBeats: window.sourceOffsetBeats,
        lengthBeats: window.lengthBeats,
      });
      if (this.active === session) this.active = null;
      resetRecordingRuntime(placement.discardedReason);
      return {
        sessionId: session.id,
        trackId: session.trackId,
        clipId: placement.clipId,
        sampleId,
        frameCount: capture.frameCount,
        sampleRate: capture.sampleRate,
        startBeat: window.startBeat,
        sourceOffsetBeats: window.sourceOffsetBeats,
        lengthBeats: window.lengthBeats,
        cancelled: false,
        discardedReason: placement.discardedReason,
      };
    } catch (error) {
      this.cleanupResources(session);
      if (this.active === session) this.active = null;
      if (
        session.cancelRequested ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        const reason = session.cancelReason ?? t("recording.cancelled");
        resetRecordingRuntime(reason);
        return this.emptyResult(session, true, reason);
      }
      const message = errorMessage(error);
      publishRecordingRuntime({
        phase: "error",
        sessionId: null,
        trackId: null,
        error: message,
      });
      throw error;
    }
  }

  private async failSetup(session: ActiveSession, error: unknown): Promise<void> {
    this.cleanupResources(session);
    if (this.active === session) this.active = null;
    if (session.cancelRequested || (error instanceof DOMException && error.name === "AbortError")) {
      resetRecordingRuntime(session.cancelReason ?? t("recording.cancelled"));
      return;
    }
    publishRecordingRuntime({
      phase: "error",
      sessionId: null,
      trackId: null,
      error: errorMessage(error),
    });
  }

  private cleanupResources(session: ActiveSession): void {
    if (session.resourcesCleaned) return;
    session.resourcesCleaned = true;
    session.startTask?.cancel();
    session.startTask = null;
    session.metronomeStartTask?.cancel();
    session.metronomeStartTask = null;
    for (const click of session.countInClicks) click.cancel();
    session.countInClicks.length = 0;
    this.rejectPending(session, abortError());
    if (session.recorder) {
      session.recorder.port.onmessage = null;
      session.recorder.port.onmessageerror = null;
    }
    safeDisconnect(session.source);
    safeDisconnect(session.recorder);
    safeDisconnect(session.monitor);
    for (const track of session.stream?.getTracks() ?? []) {
      try {
        track.stop();
      } catch {
        // MediaStream tracks can be ended by the browser before cleanup.
      }
    }
    session.stream = null;
    session.source = null;
    session.recorder = null;
    session.monitor = null;
    this.cancelMidiCapture(session);
    this.deactivateRecordingIndicator(session);
    if (session.metronomeOverrideActive) {
      session.metronomeOverrideActive = false;
      this.deps.setMetronome(session.originalMetronomeOn);
    }
  }

  private stopMidiCapture(session: ActiveSession): void {
    if (!session.midiCaptureActive) return;
    session.midiCaptureActive = false;
    const context = this.deps.getContext();
    const captureStopBeat =
      context && this.deps.recordingBeatAt
        ? this.deps.recordingBeatAt(context.currentTime)
        : this.deps.positionBeats();
    this.deps.stopMidiCapture?.(captureStopBeat);
  }

  private cancelMidiCapture(session: ActiveSession): void {
    if (!session.midiCaptureActive) return;
    session.midiCaptureActive = false;
    this.deps.cancelMidiCapture?.();
  }

  private deactivateRecordingIndicator(session: ActiveSession): void {
    if (!session.recordingIndicatorActive) return;
    session.recordingIndicatorActive = false;
    this.deps.setRecordingIndicator(false);
  }

  private rejectPending(session: ActiveSession, reason: unknown): void {
    for (const pending of session.pendingRequests.values()) {
      pending.timeout.cancel();
      pending.reject(reason);
    }
    session.pendingRequests.clear();
  }

  private emptyResult(
    session: ActiveSession,
    cancelled: boolean,
    discardedReason: string,
  ): AudioRecordingResult {
    return {
      sessionId: session.id,
      trackId: session.trackId,
      clipId: null,
      sampleId: null,
      frameCount: session.assembler?.frameCount ?? 0,
      sampleRate: session.assembler?.sampleRate ?? 0,
      startBeat: session.recordStartBeat,
      sourceOffsetBeats: 0,
      lengthBeats: 0,
      cancelled,
      discardedReason,
    };
  }
}

export const audioRecordingController = new AudioRecordingController();
