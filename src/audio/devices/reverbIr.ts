export type ReverbPreset = 0 | 1 | 2;

export interface ReverbIrSpec {
  readonly preset: ReverbPreset;
  readonly size: number;
  readonly sampleRate: number;
  readonly duration: number;
  readonly decay: number;
  readonly brightness: number;
  readonly key: string;
}

export interface ReverbIrData {
  readonly key: string;
  readonly sampleRate: number;
  readonly channels: readonly [
    Float32Array<ArrayBuffer>,
    Float32Array<ArrayBuffer>,
  ];
}

export interface ReverbIrWorkerRequest {
  readonly id: number;
  readonly spec: ReverbIrSpec;
}

export interface ReverbIrWorkerResponse {
  readonly id: number;
  readonly key: string;
  readonly sampleRate: number;
  readonly channelBuffers: readonly [ArrayBuffer, ArrayBuffer];
}

export const REVERB_IR_CACHE_LIMIT = 12;

const impulseCache = new Map<string, AudioBuffer>();

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function makeReverbIrKey(
  preset: ReverbPreset,
  size: number,
  sampleRate: number,
): string {
  return `${preset}:${size.toFixed(2)}:${sampleRate}`;
}

export function makeReverbIrSpec(
  presetValue: number,
  sizeValue: number,
  sampleRateValue: number,
): ReverbIrSpec {
  const safePreset = Number.isFinite(presetValue) ? presetValue : 1;
  const safeSize = Number.isFinite(sizeValue) ? sizeValue : 1;
  const safeSampleRate = Number.isFinite(sampleRateValue) ? sampleRateValue : 48_000;
  const preset = Math.round(clamp(safePreset, 0, 2)) as ReverbPreset;
  const size = Number(clamp(safeSize, 0.2, 3).toFixed(2));
  const sampleRate = Math.max(1, Math.round(safeSampleRate));
  const properties = preset === 0
    ? { duration: 0.5 * size, decay: 4, brightness: 0.5 }
    : preset === 2
      ? { duration: 1.5 * size, decay: 3, brightness: 0.7 }
      : { duration: 2.2 * size, decay: 2.5, brightness: 0.35 };
  return {
    preset,
    size,
    sampleRate,
    duration: Math.max(0.1, properties.duration),
    decay: properties.decay,
    brightness: properties.brightness,
    key: makeReverbIrKey(preset, size, sampleRate),
  };
}

function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** A compact deterministic PRNG with a 32-bit state. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateReverbIrData(spec: ReverbIrSpec): ReverbIrData {
  const length = Math.max(1, Math.floor(spec.sampleRate * spec.duration));
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const random = mulberry32(hashString(spec.key));

  for (const channel of [left, right]) {
    let previous = 0;
    for (let index = 0; index < length; index += 1) {
      const phase = 1 - index / length;
      const noise = (random() * 2 - 1) * Math.pow(phase, spec.decay);
      const filtered = previous + spec.brightness * (noise - previous);
      previous = filtered;
      channel[index] = filtered;
    }
  }

  return { key: spec.key, sampleRate: spec.sampleRate, channels: [left, right] };
}

export function getCachedReverbIr(key: string): AudioBuffer | null {
  const cached = impulseCache.get(key);
  if (!cached) return null;
  impulseCache.delete(key);
  impulseCache.set(key, cached);
  return cached;
}

export function cacheReverbIr(key: string, buffer: AudioBuffer): AudioBuffer {
  impulseCache.delete(key);
  impulseCache.set(key, buffer);
  while (impulseCache.size > REVERB_IR_CACHE_LIMIT) {
    const oldestKey = impulseCache.keys().next().value;
    if (typeof oldestKey !== "string") break;
    impulseCache.delete(oldestKey);
  }
  return buffer;
}

export function materializeReverbIr(
  ctx: BaseAudioContext,
  data: ReverbIrData,
): AudioBuffer {
  const cached = getCachedReverbIr(data.key);
  if (cached) return cached;
  const length = data.channels[0].length;
  const buffer = ctx.createBuffer(2, length, data.sampleRate);
  buffer.copyToChannel(data.channels[0], 0);
  buffer.copyToChannel(data.channels[1], 1);
  return cacheReverbIr(data.key, buffer);
}

export function clearReverbIrCache(): void {
  impulseCache.clear();
}

export function getReverbIrCacheKeys(): readonly string[] {
  return [...impulseCache.keys()];
}
