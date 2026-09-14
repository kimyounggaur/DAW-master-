import type { AudioClip } from "@/model/clip";
import type { Project } from "@/model/project";
import { beatsToSeconds } from "@/model/time";
import { collectEvents, type AudioScheduledEvent } from "@/audio/clipEvents";
import { scheduleClipGainEnvelope } from "@/audio/clipScheduler";
import { computeAudioClipWindow } from "@/audio/clipPlaybackMath";
import { createDevice } from "@/audio/devices/registry";
import type { AudioDevice } from "@/audio/devices/types";
import { createSoftClipCurve, dbToLinear } from "@/audio/engine";
import {
  createDrumSampler,
  type DrumSampler,
} from "@/audio/instruments/drumSampler";
import {
  createSimpleSynth,
  type SimpleSynth,
} from "@/audio/instruments/simpleSynth";
import { scheduleMetronomeClick } from "@/audio/metronome";
import { buildValidSendPlan } from "@/audio/tracks/routingRules";
import { computeEffectiveMute } from "@/audio/tracks/soloState";
import { getDecodedSample } from "@/storage/opfs";
import {
  resolveRenderPlan,
  type BounceRangeRequest,
  type RenderPlan,
} from "./renderPlan";

export interface BounceOptions {
  sampleRate?: number;
  numChannels?: 1 | 2;
  includeLauncher?: boolean;
  includeMetronome?: boolean;
  range?: BounceRangeRequest;
  /** Null/undefined uses automatic tail; a number is a minimum, capped at 10s. */
  tailSeconds?: number | null;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

interface OfflineTrack {
  input: GainNode;
  preFaderTap: GainNode;
  gain: GainNode;
  pan: StereoPannerNode;
  postFaderTap: GainNode;
  output: GainNode;
  devices: AudioDevice[];
}

type OfflineInstrument =
  | { readonly kind: "simpleSynth"; readonly impl: SimpleSynth }
  | { readonly kind: "drumSampler"; readonly impl: DrumSampler };

interface OfflineGraph {
  readonly finalMix: GainNode;
  readonly trackNodes: Map<string, OfflineTrack>;
  readonly instruments: Map<string, OfflineInstrument>;
  readonly transientNodes: AudioNode[];
}

function abortError(): DOMException {
  return new DOMException("Export cancelled.", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function finiteSampleRate(sampleRate: number | undefined): number {
  if (!Number.isFinite(sampleRate)) return 48_000;
  return Math.max(8_000, Math.min(192_000, Math.round(sampleRate ?? 48_000)));
}

function buildOfflineGraph(
  ctx: OfflineAudioContext,
  project: Project,
): OfflineGraph {
  const finalMix = ctx.createGain();
  finalMix.gain.value = 1;
  const softClipper = ctx.createWaveShaper();
  softClipper.curve = createSoftClipCurve();
  softClipper.oversample = "4x";
  const masterTrack = project.tracks.find((track) => track.type === "master");
  if (masterTrack?.mixer.softClipperBypass) {
    finalMix.connect(ctx.destination);
  } else {
    finalMix.connect(softClipper).connect(ctx.destination);
  }

  const trackNodes = new Map<string, OfflineTrack>();
  const effectiveMutes = computeEffectiveMute(project.tracks);
  for (const track of project.tracks) {
    const input = ctx.createGain();
    const preFaderTap = ctx.createGain();
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    const postFaderTap = ctx.createGain();
    const output = ctx.createGain();
    const volumeDb = Number.isFinite(track.mixer.volumeDb)
      ? Math.max(-60, Math.min(12, track.mixer.volumeDb))
      : 0;
    gain.gain.value = dbToLinear(volumeDb);
    pan.pan.value = Number.isFinite(track.mixer.pan)
      ? Math.max(-1, Math.min(1, track.mixer.pan))
      : 0;
    output.gain.value = effectiveMutes.get(track.id) ? 0 : 1;

    const devices: AudioDevice[] = [];
    let cursor: AudioNode = input;
    for (const state of track.devices) {
      const device = createDevice(state.kind, ctx, {
        bpm: project.meta.bpm,
        followProjectTempo: false,
      });
      if (!device) continue;
      for (const param of device.params) {
        const value = state.params[param.id];
        if (typeof value === "number") device.set(param.id, value);
      }
      device.setBypass(state.bypass);
      cursor.connect(device.input);
      cursor = device.output;
      devices.push(device);
    }
    cursor.connect(preFaderTap);
    preFaderTap
      .connect(gain)
      .connect(pan)
      .connect(postFaderTap)
      .connect(output);
    trackNodes.set(track.id, {
      input,
      preFaderTap,
      gain,
      pan,
      postFaderTap,
      output,
      devices,
    });
  }

  const masterNode = masterTrack ? trackNodes.get(masterTrack.id) ?? null : null;
  for (const track of project.tracks) {
    const node = trackNodes.get(track.id);
    if (!node) continue;
    if (track.type === "master") node.output.connect(finalMix);
    else node.output.connect(masterNode?.input ?? finalMix);
  }

  const transientNodes: AudioNode[] = [softClipper];
  for (const route of buildValidSendPlan(project.tracks)) {
    const source = trackNodes.get(route.sourceTrackId);
    const target = trackNodes.get(route.targetTrackId);
    if (!source || !target) continue;
    const sendGain = ctx.createGain();
    sendGain.gain.value = effectiveMutes.get(route.sourceTrackId)
      ? 0
      : dbToLinear(Math.max(-60, Math.min(12, route.amountDb)));
    const tap = route.preFader ? source.preFaderTap : source.postFaderTap;
    tap.connect(sendGain).connect(target.input);
    transientNodes.push(sendGain);
  }

  const instruments = new Map<string, OfflineInstrument>();
  for (const track of project.tracks) {
    const node = trackNodes.get(track.id);
    const state = track.instrument;
    if (!node || !state) continue;
    if (state.kind === "simpleSynth") {
      const impl = createSimpleSynth(ctx, track.id);
      for (const [name, value] of Object.entries(state.params)) {
        if (Number.isFinite(value)) impl.setParam(name, value);
      }
      impl.output.connect(node.input);
      instruments.set(track.id, { kind: "simpleSynth", impl });
    } else if (state.kind === "drumSampler") {
      const impl = createDrumSampler(ctx, track.id);
      impl.output.connect(node.input);
      instruments.set(track.id, { kind: "drumSampler", impl });
    }
  }

  return { finalMix, trackNodes, instruments, transientNodes };
}

async function loadOfflineInstruments(
  instruments: ReadonlyMap<string, OfflineInstrument>,
): Promise<void> {
  await Promise.all(
    [...instruments.values()].map((instrument) =>
      instrument.kind === "drumSampler"
        ? instrument.impl.load()
        : Promise.resolve(),
    ),
  );
}

function beatToRenderTime(beat: number, plan: RenderPlan, bpm: number): number {
  return beatsToSeconds(beat - plan.startBeat, bpm);
}

async function scheduleOfflineAudio(
  ctx: OfflineAudioContext,
  event: AudioScheduledEvent,
  destination: AudioNode,
  plan: RenderPlan,
  bpm: number,
): Promise<void> {
  const clip: AudioClip = event.clip;
  if (!clip.sampleId) return;
  const buffer = await getDecodedSample(clip.sampleId);
  if (!buffer) return;
  const rangeEndTime = beatToRenderTime(plan.endBeat, plan, bpm);
  const eventHardStop =
    event.hardStopBeat === undefined
      ? undefined
      : beatToRenderTime(event.hardStopBeat, plan, bpm);
  const hardStopCtxTime = Math.min(
    rangeEndTime,
    eventHardStop ?? Number.POSITIVE_INFINITY,
  );
  const playback = computeAudioClipWindow({
    bpm,
    clipLengthBeats: clip.lengthBeats,
    clipOffsetBeats: clip.offsetBeats,
    pitchSemitones: clip.pitchSemitones,
    windowLocalFromBeat: event.localFromBeat,
    windowLocalToBeat: event.localToBeat,
    windowStartCtxTime: beatToRenderTime(event.beat, plan, bpm),
    nowCtxTime: 0,
    bufferDurationSeconds: buffer.duration,
    hardStopCtxTime,
  });
  if (!playback) return;
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  source.buffer = buffer;
  source.playbackRate.setValueAtTime(playback.playbackRate, playback.startsAt);
  scheduleClipGainEnvelope(gain.gain, clip, bpm, playback);
  source.connect(gain).connect(destination);
  source.start(
    playback.startsAt,
    playback.sourceOffsetSeconds,
    playback.sourceDurationSeconds,
  );
  source.stop(playback.endsAt);
}

async function scheduleOfflineEvents(
  ctx: OfflineAudioContext,
  project: Project,
  graph: OfflineGraph,
  plan: RenderPlan,
  options: BounceOptions,
): Promise<void> {
  await loadOfflineInstruments(graph.instruments);
  throwIfAborted(options.signal);
  const events = collectEvents(project, plan.startBeat, plan.endBeat, {
    includeLauncher: options.includeLauncher ?? false,
    includeMetronome: options.includeMetronome ?? false,
  });
  const bpm = project.meta.bpm;
  const masterTrack = project.tracks.find((track) => track.type === "master");
  const metronomeDestination = masterTrack
    ? graph.trackNodes.get(masterTrack.id)?.input ?? graph.finalMix
    : graph.finalMix;

  for (const event of events) {
    throwIfAborted(options.signal);
    if (event.kind === "metronome") {
      scheduleMetronomeClick(
        ctx,
        metronomeDestination,
        beatToRenderTime(event.beat, plan, bpm),
        event.accent,
        event.eventId,
      );
      continue;
    }
    const trackNode = graph.trackNodes.get(event.trackId);
    if (!trackNode) continue;
    if (event.kind === "drum") {
      const instrument = graph.instruments.get(event.trackId);
      if (instrument?.kind === "drumSampler") {
        instrument.impl.trigger(
          event.row,
          event.velocity,
          beatToRenderTime(event.beat, plan, bpm) + event.timeOffsetSeconds,
        );
      }
    } else if (event.kind === "note") {
      const instrument = graph.instruments.get(event.trackId);
      if (instrument?.kind === "simpleSynth") {
        instrument.impl.noteOn(
          event.pitch,
          event.velocity,
          beatToRenderTime(event.beat, plan, bpm),
        );
        instrument.impl.noteOff(
          event.pitch,
          beatToRenderTime(event.endBeat, plan, bpm),
        );
      }
    } else {
      await scheduleOfflineAudio(ctx, event, trackNode.input, plan, bpm);
    }
  }
}

export async function renderOfflineContextWithCheckpoints(
  ctx: OfflineAudioContext,
  durationSeconds: number,
  options: BounceOptions,
): Promise<AudioBuffer> {
  throwIfAborted(options.signal);
  options.onProgress?.(0);
  const checkpointCount = 20;
  const lastSuspendIndex = checkpointCount - 1;
  let pendingSuspend = ctx.suspend(durationSeconds / checkpointCount);
  let rejectAbort: ((reason: DOMException) => void) | null = null;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = (): void => {
    rejectAbort?.(abortError());
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const rendering = ctx.startRendering();
  void rendering.catch(() => undefined);
  try {
    for (let index = 1; index <= lastSuspendIndex; index += 1) {
      await Promise.race([pendingSuspend, aborted]);
      throwIfAborted(options.signal);
      options.onProgress?.(index / checkpointCount);
      if (index < lastSuspendIndex) {
        pendingSuspend = ctx.suspend(
          (durationSeconds * (index + 1)) / checkpointCount,
        );
      }
      await ctx.resume();
    }
    const rendered = await Promise.race([rendering, aborted]);
    throwIfAborted(options.signal);
    options.onProgress?.(1);
    return rendered;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

function disposeOfflineGraph(graph: OfflineGraph): void {
  for (const instrument of graph.instruments.values()) instrument.impl.dispose();
  graph.instruments.clear();
  for (const node of graph.trackNodes.values()) {
    for (const device of node.devices) device.dispose();
    node.input.disconnect();
    node.preFaderTap.disconnect();
    node.gain.disconnect();
    node.pan.disconnect();
    node.postFaderTap.disconnect();
    node.output.disconnect();
  }
  graph.trackNodes.clear();
  for (const node of graph.transientNodes) node.disconnect();
  graph.finalMix.disconnect();
}

export async function bounceProject(
  project: Project,
  options: BounceOptions = {},
): Promise<AudioBuffer> {
  throwIfAborted(options.signal);
  const sampleRate = finiteSampleRate(options.sampleRate);
  const numberOfChannels = options.numChannels ?? 2;
  const plan = resolveRenderPlan(project, {
    ...(options.range === undefined ? {} : { range: options.range }),
    ...(options.tailSeconds === undefined
      ? {}
      : { tailSeconds: options.tailSeconds }),
  });
  const frameCount = Math.max(1, Math.ceil(plan.durationSeconds * sampleRate));
  const ctx = new OfflineAudioContext({
    numberOfChannels,
    length: frameCount,
    sampleRate,
  });
  const graph = buildOfflineGraph(ctx, project);
  try {
    await scheduleOfflineEvents(ctx, project, graph, plan, options);
    return await renderOfflineContextWithCheckpoints(
      ctx,
      frameCount / sampleRate,
      options,
    );
  } finally {
    disposeOfflineGraph(graph);
  }
}
