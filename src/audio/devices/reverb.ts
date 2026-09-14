import { engine } from "../engine";
import type { AudioDevice, Param } from "./types";
import {
  generateReverbIrData,
  getCachedReverbIr,
  makeReverbIrSpec,
  materializeReverbIr,
  type ReverbIrData,
  type ReverbIrSpec,
  type ReverbIrWorkerRequest,
  type ReverbIrWorkerResponse,
} from "./reverbIr";

const PARAMS: Param[] = [
  { id: "preset", label: "Preset", min: 0, max: 2, default: 1, scale: "linear" },
  { id: "size", label: "Size", min: 0.2, max: 3.0, default: 1.0, scale: "linear", unit: "s" },
  { id: "mix", label: "Mix", min: 0, max: 1, default: 0.3, scale: "linear" },
];

interface PendingWorkerRequest {
  readonly resolve: (data: ReverbIrData) => void;
  readonly reject: (reason: Error) => void;
}

let worker: Worker | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingWorkerRequest>();
const inFlightByKey = new Map<string, Promise<ReverbIrData>>();

function rejectPendingRequests(reason: Error): void {
  for (const pending of pendingRequests.values()) pending.reject(reason);
  pendingRequests.clear();
}

function stopWorker(reason = new Error("Reverb IR worker stopped")): void {
  worker?.terminate();
  worker = null;
  rejectPendingRequests(reason);
}

function getWorker(): Worker {
  if (worker) return worker;
  const nextWorker = new Worker(
    new URL("../../workers/irGenerator.worker.ts", import.meta.url),
    { type: "module", name: "flowdaw-reverb-ir" },
  );
  nextWorker.onmessage = (event: MessageEvent<ReverbIrWorkerResponse>): void => {
    const pending = pendingRequests.get(event.data.id);
    if (!pending) return;
    pendingRequests.delete(event.data.id);
    pending.resolve({
      key: event.data.key,
      sampleRate: event.data.sampleRate,
      channels: [
        new Float32Array(event.data.channelBuffers[0]),
        new Float32Array(event.data.channelBuffers[1]),
      ],
    });
  };
  nextWorker.onerror = (): void => {
    stopWorker(new Error("Reverb IR worker failed"));
  };
  nextWorker.onmessageerror = (): void => {
    stopWorker(new Error("Reverb IR worker returned an unreadable response"));
  };
  worker = nextWorker;
  return nextWorker;
}

function requestWorkerIr(spec: ReverbIrSpec): Promise<ReverbIrData> {
  const existing = inFlightByKey.get(spec.key);
  if (existing) return existing;

  const request = new Promise<ReverbIrData>((resolve, reject) => {
    const id = nextRequestId;
    nextRequestId += 1;
    pendingRequests.set(id, { resolve, reject });
    const message: ReverbIrWorkerRequest = { id, spec };
    try {
      getWorker().postMessage(message);
    } catch (error) {
      pendingRequests.delete(id);
      reject(error instanceof Error ? error : new Error("Unable to generate reverb IR"));
    }
  });
  inFlightByKey.set(spec.key, request);
  const clearRequest = (): void => {
    if (inFlightByKey.get(spec.key) === request) inFlightByKey.delete(spec.key);
  };
  void request.then(clearRequest, clearRequest);
  return request;
}

function canUseWorker(ctx: BaseAudioContext): boolean {
  if (typeof Worker === "undefined") return false;
  if (
    typeof OfflineAudioContext !== "undefined" &&
    ctx instanceof OfflineAudioContext
  ) {
    return false;
  }
  // `startRendering` is also a reliable fallback for prefixed Safari offline
  // contexts where the global OfflineAudioContext constructor may differ.
  return !("startRendering" in ctx);
}

function makeNeutralImpulse(ctx: BaseAudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(2, 1, ctx.sampleRate);
  buffer.getChannelData(0)[0] = 1;
  buffer.getChannelData(1)[0] = 1;
  return buffer;
}

export function createReverb(ctxOverride?: BaseAudioContext): AudioDevice {
  const ctx = ctxOverride ?? engine.ctx;
  if (!ctx) throw new Error("engine not ready");
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  const conv = ctx.createConvolver();
  conv.normalize = true;
  conv.buffer = makeNeutralImpulse(ctx);

  input.connect(dry);
  input.connect(conv);
  conv.connect(wet);
  dry.connect(output);
  wet.connect(output);

  const values: Record<string, number> = {};
  for (const param of PARAMS) values[param.id] = param.default;
  let bypassed = false;
  let disposed = false;
  let impulseRevision = 0;
  let requestedImpulseKey: string | null = null;

  const write = (param: AudioParam, value: number, immediate: boolean): void => {
    if (immediate) param.value = value;
    else param.setTargetAtTime(value, ctx.currentTime, 0.008);
  };

  const installImpulse = (spec: ReverbIrSpec, data: ReverbIrData): void => {
    if (disposed || requestedImpulseKey !== spec.key) return;
    conv.buffer = materializeReverbIr(ctx, data);
  };

  const applyImpulse = (): void => {
    const spec = makeReverbIrSpec(
      values.preset ?? 1,
      values.size ?? 1,
      ctx.sampleRate,
    );
    if (requestedImpulseKey === spec.key) return;
    requestedImpulseKey = spec.key;
    impulseRevision += 1;
    const revision = impulseRevision;
    const cached = getCachedReverbIr(spec.key);
    if (cached) {
      conv.buffer = cached;
      return;
    }

    if (!canUseWorker(ctx)) {
      installImpulse(spec, generateReverbIrData(spec));
      return;
    }

    void requestWorkerIr(spec)
      .then((data) => {
        if (disposed || revision !== impulseRevision) return;
        installImpulse(spec, data);
      })
      .catch(() => {
        if (disposed || revision !== impulseRevision) return;
        installImpulse(spec, generateReverbIrData(spec));
      });
  };

  const applyMix = (immediate: boolean): void => {
    const mix = values.mix ?? 0.3;
    write(dry.gain, bypassed ? 1 : 1 - mix, immediate);
    write(wet.gain, bypassed ? 0 : mix, immediate);
  };

  applyImpulse();
  applyMix(true);

  return {
    kind: "reverb",
    input,
    output,
    params: PARAMS,
    set: (id, value) => {
      if (disposed || values[id] === value) return;
      values[id] = value;
      if (id === "preset" || id === "size") applyImpulse();
      else if (id === "mix") applyMix(false);
    },
    get: (id) => values[id] ?? 0,
    setBypass: (nextBypass) => {
      if (disposed || bypassed === nextBypass) return;
      bypassed = nextBypass;
      applyMix(false);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      impulseRevision += 1;
      input.disconnect();
      output.disconnect();
      conv.disconnect();
      dry.disconnect();
      wet.disconnect();
    },
  };
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => stopWorker());
}
