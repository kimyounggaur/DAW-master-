import { engine, dbToLinear } from "../engine";
import type { Track } from "@/model/track";
import { useProjectStore } from "@/state/projectStore";
import { buildValidSendPlan } from "./routingRules";
import { computeEffectiveMute } from "./soloState";
import {
  automationTargetKey,
  type AutomationLane,
  type AutomationTarget,
} from "@/model/automation";

export interface TrackNode {
  input: GainNode;
  /** Device-chain destination and pre-fader send tap. */
  preFaderTap: GainNode;
  gain: GainNode;
  pan: StereoPannerNode;
  postFaderTap: GainNode;
  /** Mute/solo gate. */
  output: GainNode;
  meter?: AnalyserNode;
}

interface SendNode {
  readonly sourceTrackId: string;
  readonly targetTrackId: string;
  /** User/automation controlled send level. */
  readonly gain: GainNode;
  /** Independent mute/solo safety gate. */
  readonly gate: GainNode;
  preFader: boolean;
}

const nodes = new Map<string, TrackNode>();
const mainRouteTargets = new Map<string, AudioNode>();
const sendNodes = new Map<string, SendNode>();
const meterBuffers = new WeakMap<AnalyserNode, Float32Array<ArrayBuffer>>();
let routedMasterTrackId: string | null = null;

function sendKey(sourceTrackId: string, targetTrackId: string): string {
  return `${sourceTrackId}\u0000${targetTrackId}`;
}

function safelyDisconnect(node: AudioNode, destination?: AudioNode): void {
  try {
    if (destination) node.disconnect(destination);
    else node.disconnect();
  } catch {
    // Disconnect is intentionally idempotent across project replacement.
  }
}

function createNode(ctx: AudioContext): TrackNode {
  const input = ctx.createGain();
  const preFaderTap = ctx.createGain();
  const gain = ctx.createGain();
  const pan = ctx.createStereoPanner();
  const postFaderTap = ctx.createGain();
  const output = ctx.createGain();
  const meter = ctx.createAnalyser();
  meter.fftSize = 512;

  // This direct connection is the initial no-device path. Device-chain sync
  // owns input's downstream connection thereafter.
  input.connect(preFaderTap);
  preFaderTap.connect(gain);
  gain.connect(pan);
  pan.connect(postFaderTap);
  postFaderTap.connect(output);
  output.connect(meter);

  return { input, preFaderTap, gain, pan, postFaderTap, output, meter };
}

function belongsToContext(node: TrackNode, ctx: AudioContext): boolean {
  return node.input.context === ctx;
}

function ensureNode(trackId: string, ctx: AudioContext): TrackNode {
  const existing = nodes.get(trackId);
  if (existing && belongsToContext(existing, ctx)) return existing;
  if (existing) destroyTrackNode(trackId);
  const node = createNode(ctx);
  nodes.set(trackId, node);
  return node;
}

function connectMainRoute(track: Track, node: TrackNode, masterNode: TrackNode | null): void {
  const target = track.type === "master" ? engine.master : (masterNode?.input ?? engine.master);
  if (!target) return;

  const previous = mainRouteTargets.get(track.id);
  if (previous === target) return;
  if (previous) safelyDisconnect(node.output, previous);
  node.output.connect(target);
  mainRouteTargets.set(track.id, target);
}

function destroySendNode(key: string, send: SendNode): void {
  const source = nodes.get(send.sourceTrackId);
  const tap = send.preFader ? source?.preFaderTap : source?.postFaderTap;
  if (tap) safelyDisconnect(tap, send.gain);
  safelyDisconnect(send.gain);
  safelyDisconnect(send.gate);
  sendNodes.delete(key);
}

function syncSendRoutes(
  tracks: readonly Track[],
  automation: readonly AutomationLane[],
  effectiveMutes: ReadonlyMap<string, boolean>,
  ctx: AudioContext,
): void {
  const plan = buildValidSendPlan(tracks);
  const wantedKeys = new Set(
    plan.map((route) => sendKey(route.sourceTrackId, route.targetTrackId)),
  );

  for (const [key, send] of sendNodes) {
    if (!wantedKeys.has(key)) destroySendNode(key, send);
  }

  for (const route of plan) {
    const source = nodes.get(route.sourceTrackId);
    const target = nodes.get(route.targetTrackId);
    if (!source || !target) continue;
    const key = sendKey(route.sourceTrackId, route.targetTrackId);
    let send = sendNodes.get(key);
    if (!send) {
      const gain = ctx.createGain();
      const gate = ctx.createGain();
      gain.gain.value = dbToLinear(Math.max(-60, Math.min(12, route.amountDb)));
      gate.gain.value = 0;
      const tap = route.preFader ? source.preFaderTap : source.postFaderTap;
      tap.connect(gain);
      gain.connect(gate).connect(target.input);
      send = {
        sourceTrackId: route.sourceTrackId,
        targetTrackId: route.targetTrackId,
        gain,
        gate,
        preFader: route.preFader,
      };
      sendNodes.set(key, send);
    } else if (send.preFader !== route.preFader) {
      const previousTap = send.preFader ? source.preFaderTap : source.postFaderTap;
      const nextTap = route.preFader ? source.preFaderTap : source.postFaderTap;
      safelyDisconnect(previousTap, send.gain);
      nextTap.connect(send.gain);
      send.preFader = route.preFader;
    }

    // Muted-by-user or muted-by-solo sources must not leak through a pre-fader
    // send into an otherwise audible bus.
    const sourceTrack = tracks.find((track) => track.id === route.sourceTrackId);
    const sendIndex =
      sourceTrack?.mixer.sends.findIndex(
        (candidate) => candidate.targetTrackId === route.targetTrackId,
      ) ?? -1;
    if (!isAutomated(automation, { kind: "trackSend", trackId: route.sourceTrackId, sendIndex })) {
      const amount = dbToLinear(Math.max(-60, Math.min(12, route.amountDb)));
      send.gain.gain.setTargetAtTime(amount, ctx.currentTime, 0.01);
    }
    send.gate.gain.setTargetAtTime(
      effectiveMutes.get(route.sourceTrackId) ? 0 : 1,
      ctx.currentTime,
      0.01,
    );
  }
}

function syncMixerValues(
  tracks: readonly Track[],
  automation: readonly AutomationLane[],
  effectiveMutes: ReadonlyMap<string, boolean>,
  ctx: AudioContext,
): void {
  for (const track of tracks) {
    const node = nodes.get(track.id);
    if (!node) continue;
    const volumeDb = Number.isFinite(track.mixer.volumeDb)
      ? Math.max(-60, Math.min(12, track.mixer.volumeDb))
      : 0;
    const pan = Number.isFinite(track.mixer.pan) ? Math.max(-1, Math.min(1, track.mixer.pan)) : 0;
    if (!isAutomated(automation, { kind: "trackVolume", trackId: track.id })) {
      node.gain.gain.setTargetAtTime(dbToLinear(volumeDb), ctx.currentTime, 0.01);
    }
    if (!isAutomated(automation, { kind: "trackPan", trackId: track.id })) {
      node.pan.pan.setTargetAtTime(pan, ctx.currentTime, 0.01);
    }
    node.output.gain.setTargetAtTime(effectiveMutes.get(track.id) ? 0 : 1, ctx.currentTime, 0.01);
  }

  const master = tracks.find((track) => track.type === "master");
  engine.setSoftClipperBypass(master?.mixer.softClipperBypass ?? false);
}

/** Reconcile graph topology and mixer values without touching device wiring. */
export function syncAll(): void {
  const ctx = engine.ctx;
  if (!ctx || !engine.master) return;
  const project = useProjectStore.getState().project;
  const tracks = project.tracks;
  const trackIds = new Set(tracks.map((track) => track.id));

  for (const [trackId, node] of nodes) {
    if (!trackIds.has(trackId) || !belongsToContext(node, ctx)) {
      destroyTrackNode(trackId);
    }
  }

  const masterTrack = tracks.find((track) => track.type === "master");
  const orderedTracks = masterTrack
    ? [masterTrack, ...tracks.filter((track) => track.id !== masterTrack.id)]
    : tracks;
  for (const track of orderedTracks) ensureNode(track.id, ctx);

  const masterNode = masterTrack ? (nodes.get(masterTrack.id) ?? null) : null;
  engine.routeBusTo(masterNode?.input ?? null);
  routedMasterTrackId = masterTrack?.id ?? null;
  for (const track of tracks) {
    const node = nodes.get(track.id);
    if (node) connectMainRoute(track, node, masterNode);
  }

  const effectiveMutes = computeEffectiveMute(tracks);
  syncSendRoutes(tracks, project.automation, effectiveMutes, ctx);
  syncMixerValues(tracks, project.automation, effectiveMutes, ctx);
}

function isAutomated(automation: readonly AutomationLane[], target: AutomationTarget): boolean {
  const key = automationTargetKey(target);
  return automation.some(
    (lane) => lane.points.length > 0 && automationTargetKey(lane.target) === key,
  );
}

export function getOrCreateTrackNode(trackId: string): TrackNode | null {
  if (!engine.ctx || !engine.master) return null;
  const existing = nodes.get(trackId);
  if (existing && belongsToContext(existing, engine.ctx)) return existing;
  syncAll();
  return nodes.get(trackId) ?? null;
}

export function getTrackNode(trackId: string): TrackNode | null {
  return nodes.get(trackId) ?? null;
}

export function getSendGainNode(sourceTrackId: string, targetTrackId: string): GainNode | null {
  return sendNodes.get(sendKey(sourceTrackId, targetTrackId))?.gain ?? null;
}

export function getSendGateNode(sourceTrackId: string, targetTrackId: string): GainNode | null {
  return sendNodes.get(sendKey(sourceTrackId, targetTrackId))?.gate ?? null;
}

export function destroyTrackNode(trackId: string): void {
  for (const [key, send] of [...sendNodes]) {
    if (send.sourceTrackId === trackId || send.targetTrackId === trackId) {
      destroySendNode(key, send);
    }
  }

  const node = nodes.get(trackId);
  if (!node) return;
  const mainTarget = mainRouteTargets.get(trackId);
  if (mainTarget) safelyDisconnect(node.output, mainTarget);
  safelyDisconnect(node.input);
  safelyDisconnect(node.preFaderTap);
  safelyDisconnect(node.gain);
  safelyDisconnect(node.pan);
  safelyDisconnect(node.postFaderTap);
  safelyDisconnect(node.output);
  if (node.meter) safelyDisconnect(node.meter);
  nodes.delete(trackId);
  mainRouteTargets.delete(trackId);

  if (routedMasterTrackId === trackId) {
    routedMasterTrackId = null;
    engine.routeBusTo(null);
  }
}

export function destroyAllTrackNodes(): void {
  for (const trackId of [...nodes.keys()]) destroyTrackNode(trackId);
}

export function syncFromTrack(_trackId: string): void {
  syncAll();
}

type MixerSnapshot = ReadonlyMap<
  string,
  { readonly type: Track["type"]; readonly mixer: Track["mixer"] }
>;

function takeMixerSnapshot(tracks: readonly Track[]): MixerSnapshot {
  return new Map(tracks.map((track) => [track.id, { type: track.type, mixer: track.mixer }]));
}

function mixerSnapshotsMatch(previous: MixerSnapshot, next: MixerSnapshot): boolean {
  if (previous.size !== next.size) return false;
  for (const [trackId, value] of previous) {
    const candidate = next.get(trackId);
    if (!candidate || candidate.type !== value.type || candidate.mixer !== value.mixer) {
      return false;
    }
  }
  return true;
}

export function subscribeMixerSync(): () => void {
  let previous = takeMixerSnapshot(useProjectStore.getState().project.tracks);
  const unsubProject = useProjectStore.subscribe((state) => {
    const next = takeMixerSnapshot(state.project.tracks);
    if (mixerSnapshotsMatch(previous, next)) return;
    previous = next;
    syncAll();
  });
  const unsubReady = engine.onReady(() => syncAll());
  return () => {
    unsubProject();
    unsubReady();
  };
}

/** Reads RMS + Peak from the analyser (0..1 range, linear). */
export function readMeter(node: TrackNode): { rms: number; peak: number } {
  if (!node.meter) return { rms: 0, peak: 0 };
  let buf = meterBuffers.get(node.meter);
  if (!buf || buf.length !== node.meter.fftSize) {
    buf = new Float32Array(node.meter.fftSize);
    meterBuffers.set(node.meter, buf);
  }
  node.meter.getFloatTimeDomainData(buf);
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < buf.length; i += 1) {
    const v = buf[i] ?? 0;
    sum += v * v;
    const absolute = Math.abs(v);
    if (absolute > peak) peak = absolute;
  }
  return { rms: Math.sqrt(sum / buf.length), peak };
}
