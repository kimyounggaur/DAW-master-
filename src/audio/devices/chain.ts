import { engine } from "../engine";
import { useProjectStore } from "@/state/projectStore";
import { getOrCreateTrackNode, type TrackNode } from "../tracks/trackGraph";
import { createDevice, DEVICE_KINDS } from "./registry";
import type { AudioDevice } from "./types";
import type { DeviceState } from "@/model/track";

export const DEVICE_REWIRE_FADE_SECONDS = 0.012;

interface DeviceRecord {
  kind: string;
  device: AudioDevice;
}

interface AppliedDeviceState {
  bypass: boolean;
  params: Record<string, number>;
}

interface ChainState {
  ctx: AudioContext;
  input: GainNode;
  preFaderTap: GainNode;
  /** Chain-owned unity gain used solely to make structural rewires click-free. */
  transition: GainNode;
  devices: Map<string, DeviceRecord>;
  applied: Map<string, AppliedDeviceState>;
  order: string[];
  pendingSpecs: DeviceState[] | null;
  rewireTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
}

const supportedKinds = new Set(DEVICE_KINDS);
const chains = new Map<string, ChainState>();

function disconnectAll(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // Disconnect is intentionally idempotent across browser implementations.
  }
}

function cloneSupportedSpecs(specs: readonly DeviceState[]): DeviceState[] {
  const seen = new Set<string>();
  const result: DeviceState[] = [];
  for (const spec of specs) {
    if (seen.has(spec.id) || !supportedKinds.has(spec.kind)) continue;
    seen.add(spec.id);
    result.push({
      id: spec.id,
      kind: spec.kind,
      bypass: spec.bypass,
      params: { ...spec.params },
    });
  }
  return result;
}

function sameStructure(chain: ChainState, specs: readonly DeviceState[]): boolean {
  if (chain.order.length !== specs.length) return false;
  return specs.every((spec, index) => {
    const current = chain.devices.get(spec.id);
    return chain.order[index] === spec.id && current?.kind === spec.kind;
  });
}

function holdAtTime(param: AudioParam, time: number): void {
  if (typeof param.cancelAndHoldAtTime === "function") {
    param.cancelAndHoldAtTime(time);
    return;
  }
  param.cancelScheduledValues(time);
  param.setValueAtTime(param.value, time);
}

function fadeTo(chain: ChainState, value: number): void {
  const now = chain.ctx.currentTime;
  holdAtTime(chain.transition.gain, now);
  chain.transition.gain.linearRampToValueAtTime(value, now + DEVICE_REWIRE_FADE_SECONDS);
}

function applyDeviceState(chain: ChainState, spec: DeviceState, record: DeviceRecord): void {
  const previous = chain.applied.get(spec.id);
  for (const param of record.device.params) {
    const value = spec.params[param.id];
    if (typeof value !== "number" || previous?.params[param.id] === value) continue;
    record.device.set(param.id, value);
  }
  if (!previous || previous.bypass !== spec.bypass) {
    record.device.setBypass(spec.bypass);
  }
  chain.applied.set(spec.id, {
    bypass: spec.bypass,
    params: { ...spec.params },
  });
}

function applyMatchingDeviceStates(chain: ChainState, specs: readonly DeviceState[]): void {
  for (const spec of specs) {
    const record = chain.devices.get(spec.id);
    if (record?.kind === spec.kind) applyDeviceState(chain, spec, record);
  }
}

function connectActiveChain(chain: ChainState): void {
  disconnectAll(chain.input);
  let previous: AudioNode = chain.input;
  for (const id of chain.order) {
    const record = chain.devices.get(id);
    if (!record) continue;
    previous.connect(record.device.input);
    previous = record.device.output;
  }
  previous.connect(chain.transition);
}

function commitPendingRewire(trackId: string, chain: ChainState): void {
  chain.rewireTimer = null;
  if (chain.disposed || !chain.pendingSpecs) return;

  const trackNode = getOrCreateTrackNode(trackId);
  if (
    !trackNode ||
    engine.ctx !== chain.ctx ||
    trackNode.input !== chain.input ||
    trackNode.preFaderTap !== chain.preFaderTap
  ) {
    const specs = chain.pendingSpecs;
    disposeTrackDevices(trackId);
    if (trackNode && engine.ctx) createInitialChain(trackId, trackNode, specs);
    return;
  }

  const specs = chain.pendingSpecs;
  chain.pendingSpecs = null;
  const previousDevices = chain.devices;
  const nextDevices = new Map<string, DeviceRecord>();
  const nextApplied = new Map<string, AppliedDeviceState>();

  for (const spec of specs) {
    const existing = previousDevices.get(spec.id);
    const record =
      existing?.kind === spec.kind
        ? existing
        : (() => {
            const device = createDevice(spec.kind, chain.ctx);
            return device ? { kind: spec.kind, device } : null;
          })();
    if (!record) continue;
    nextDevices.set(spec.id, record);
    const prior = chain.applied.get(spec.id);
    if (prior && existing === record) nextApplied.set(spec.id, prior);
  }

  for (const record of previousDevices.values()) {
    disconnectAll(record.device.output);
  }
  chain.devices = nextDevices;
  chain.applied = nextApplied;
  chain.order = specs.map((spec) => spec.id).filter((id) => nextDevices.has(id));
  for (const spec of specs) {
    const record = nextDevices.get(spec.id);
    if (record) applyDeviceState(chain, spec, record);
  }
  connectActiveChain(chain);

  for (const [id, record] of previousDevices) {
    if (nextDevices.get(id) !== record) record.device.dispose();
  }

  const now = chain.ctx.currentTime;
  chain.transition.gain.cancelScheduledValues(now);
  chain.transition.gain.setValueAtTime(0, now);
  chain.transition.gain.linearRampToValueAtTime(1, now + DEVICE_REWIRE_FADE_SECONDS);
}

function scheduleRewire(trackId: string, chain: ChainState, specs: DeviceState[]): void {
  chain.pendingSpecs = specs;
  if (chain.rewireTimer !== null) return;
  fadeTo(chain, 0);
  chain.rewireTimer = setTimeout(
    () => commitPendingRewire(trackId, chain),
    DEVICE_REWIRE_FADE_SECONDS * 1000,
  );
}

function cancelPendingRewire(chain: ChainState): void {
  if (chain.rewireTimer !== null) clearTimeout(chain.rewireTimer);
  chain.rewireTimer = null;
  chain.pendingSpecs = null;
  fadeTo(chain, 1);
}

function createInitialChain(
  trackId: string,
  trackNode: TrackNode,
  specs: readonly DeviceState[],
): ChainState | null {
  const ctx = engine.ctx;
  if (!ctx) return null;
  const transition = ctx.createGain();
  transition.gain.value = 1;
  transition.connect(trackNode.preFaderTap);
  const chain: ChainState = {
    ctx,
    input: trackNode.input,
    preFaderTap: trackNode.preFaderTap,
    transition,
    devices: new Map(),
    applied: new Map(),
    order: [],
    pendingSpecs: null,
    rewireTimer: null,
    disposed: false,
  };
  chains.set(trackId, chain);

  for (const spec of specs) {
    const device = createDevice(spec.kind, ctx);
    if (!device) continue;
    const record = { kind: spec.kind, device };
    chain.devices.set(spec.id, record);
    chain.order.push(spec.id);
    applyDeviceState(chain, spec, record);
  }
  connectActiveChain(chain);
  return chain;
}

export function syncTrackDevices(trackId: string): void {
  const ctx = engine.ctx;
  if (!ctx) return;
  const track = useProjectStore.getState().project.tracks.find((item) => item.id === trackId);
  if (!track) {
    disposeTrackDevices(trackId);
    return;
  }
  const trackNode = getOrCreateTrackNode(trackId);
  if (!trackNode) return;
  const specs = cloneSupportedSpecs(track.devices);
  let chain = chains.get(trackId);
  if (
    chain &&
    (chain.ctx !== ctx ||
      chain.input !== trackNode.input ||
      chain.preFaderTap !== trackNode.preFaderTap)
  ) {
    disposeTrackDevices(trackId);
    chain = undefined;
  }
  if (!chain) {
    createInitialChain(trackId, trackNode, specs);
    return;
  }

  applyMatchingDeviceStates(chain, specs);
  if (sameStructure(chain, specs)) {
    if (chain.pendingSpecs) cancelPendingRewire(chain);
    return;
  }
  scheduleRewire(trackId, chain, specs);
}

export function disposeTrackDevices(trackId: string): void {
  const chain = chains.get(trackId);
  if (!chain) return;
  chain.disposed = true;
  if (chain.rewireTimer !== null) clearTimeout(chain.rewireTimer);
  disconnectAll(chain.input);
  disconnectAll(chain.transition);
  for (const record of chain.devices.values()) record.device.dispose();
  chain.devices.clear();
  chain.applied.clear();
  chains.delete(trackId);
}

export function disposeAllTrackDevices(): void {
  for (const trackId of [...chains.keys()]) disposeTrackDevices(trackId);
}

export function getDeviceAutomationParam(
  trackId: string,
  deviceId: string,
  paramId: string,
): AudioParam | null {
  return chains.get(trackId)?.devices.get(deviceId)?.device.automationParams[paramId] ?? null;
}

export function getSchedulableDeviceParamIds(trackId: string, deviceId: string): readonly string[] {
  const record = chains.get(trackId)?.devices.get(deviceId);
  return record ? Object.keys(record.device.automationParams) : [];
}

export function syncAllDevices(): void {
  const tracks = useProjectStore.getState().project.tracks;
  const wanted = new Set(tracks.map((track) => track.id));
  for (const trackId of [...chains.keys()]) {
    if (!wanted.has(trackId)) disposeTrackDevices(trackId);
  }
  for (const track of tracks) syncTrackDevices(track.id);
}

function deviceReferences(): Map<string, readonly DeviceState[]> {
  return new Map(
    useProjectStore.getState().project.tracks.map((track) => [track.id, track.devices]),
  );
}

export function subscribeDeviceSync(): () => void {
  let previous = deviceReferences();
  const unsubProject = useProjectStore.subscribe(() => {
    const next = deviceReferences();
    for (const trackId of previous.keys()) {
      if (!next.has(trackId)) disposeTrackDevices(trackId);
    }
    for (const [trackId, devices] of next) {
      if (previous.get(trackId) !== devices) syncTrackDevices(trackId);
    }
    previous = next;
  });
  const unsubReady = engine.onReady(syncAllDevices);
  return () => {
    unsubProject();
    unsubReady();
  };
}
