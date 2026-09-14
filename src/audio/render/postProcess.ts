export type NormalizeTargetDb = "off" | -1 | -0.3;

export interface PeakAnalysis {
  samplePeak: number;
  samplePeakDb: number;
  truePeak: number;
  truePeakDb: number;
  truePeakClips: boolean;
}

export interface NormalizedChannels {
  channels: Float32Array[];
  appliedGain: number;
  analysis: PeakAnalysis;
}

export type PostProcessProgress = (fraction: number) => void;

const PROGRESS_SAMPLE_INTERVAL = 262_144;
const DEFAULT_OVERSAMPLE_FACTOR = 4;
const MAX_OVERSAMPLE_FACTOR = 16;
const SINC_HALF_WIDTH = 8;

interface SincKernel {
  offsets: Int8Array;
  weights: Float64Array;
  weightSum: number;
}

const sincKernelCache = new Map<number, readonly SincKernel[]>();

function finiteSample(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function toDb(value: number): number {
  return value > 0 ? 20 * Math.log10(value) : Number.NEGATIVE_INFINITY;
}

function totalSamples(channels: readonly Float32Array[]): number {
  return channels.reduce((total, channel) => total + channel.length, 0);
}

function scanSamplePeak(
  channels: readonly Float32Array[],
  onProgress?: PostProcessProgress,
): number {
  const total = totalSamples(channels);
  let completed = 0;
  let lastReported = 0;
  let peak = 0;
  onProgress?.(0);

  for (const channel of channels) {
    for (let index = 0; index < channel.length; index += 1) {
      peak = Math.max(peak, Math.abs(finiteSample(channel[index])));
      completed += 1;
      if (completed - lastReported >= PROGRESS_SAMPLE_INTERVAL) {
        lastReported = completed;
        onProgress?.(total > 0 ? completed / total : 1);
      }
    }
  }

  onProgress?.(1);
  return peak;
}

function sinc(value: number): number {
  if (Math.abs(value) < 1e-8) return 1;
  const radians = Math.PI * value;
  return Math.sin(radians) / radians;
}

function makeSincKernels(factor: number): readonly SincKernel[] {
  const cached = sincKernelCache.get(factor);
  if (cached) return cached;
  const kernels: SincKernel[] = [];
  for (let phase = 1; phase < factor; phase += 1) {
    const fraction = phase / factor;
    const offsets: number[] = [];
    const weights: number[] = [];
    for (
      let offset = -SINC_HALF_WIDTH + 1;
      offset <= SINC_HALF_WIDTH;
      offset += 1
    ) {
      const distance = fraction - offset;
      const normalizedDistance = distance / SINC_HALF_WIDTH;
      if (Math.abs(normalizedDistance) >= 1) continue;
      offsets.push(offset);
      weights.push(
        sinc(distance) * 0.5 * (1 + Math.cos(Math.PI * normalizedDistance)),
      );
    }
    kernels.push({
      offsets: Int8Array.from(offsets),
      weights: Float64Array.from(weights),
      weightSum: weights.reduce((sum, weight) => sum + weight, 0),
    });
  }
  sincKernelCache.set(factor, kernels);
  return kernels;
}

function interpolateWindowedSinc(
  channel: Float32Array,
  center: number,
  kernel: SincKernel,
): number {
  let sum = 0;
  for (let tap = 0; tap < kernel.offsets.length; tap += 1) {
    const sampleIndex = center + (kernel.offsets[tap] ?? 0);
    if (sampleIndex < 0 || sampleIndex >= channel.length) continue;
    const weight = kernel.weights[tap] ?? 0;
    sum += finiteSample(channel[sampleIndex]) * weight;
  }
  // Missing edge taps represent silence. Dividing by the complete kernel sum
  // avoids artificially amplifying the first and last few samples.
  return Math.abs(kernel.weightSum) > 1e-8 ? sum / kernel.weightSum : 0;
}

function normalizeOversampleFactor(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_OVERSAMPLE_FACTOR;
  return Math.max(1, Math.min(MAX_OVERSAMPLE_FACTOR, Math.floor(value)));
}

function scanIntersamplePeak(
  channels: readonly Float32Array[],
  factor: number,
  initialPeak: number,
  onProgress?: PostProcessProgress,
): number {
  const phases = factor - 1;
  const total = channels.reduce(
    (sum, channel) => sum + Math.max(0, channel.length - 1) * phases,
    0,
  );
  let completed = 0;
  let lastReported = 0;
  let truePeak = initialPeak;
  const kernels = makeSincKernels(factor);
  onProgress?.(0);

  if (phases > 0) {
    for (const channel of channels) {
      for (let index = 0; index + 1 < channel.length; index += 1) {
        for (const kernel of kernels) {
          const value = interpolateWindowedSinc(channel, index, kernel);
          truePeak = Math.max(truePeak, Math.abs(value));
          completed += 1;
          if (completed - lastReported >= PROGRESS_SAMPLE_INTERVAL) {
            lastReported = completed;
            onProgress?.(total > 0 ? completed / total : 1);
          }
        }
      }
    }
  }

  onProgress?.(1);
  return truePeak;
}

function makePeakAnalysis(samplePeak: number, truePeak: number): PeakAnalysis {
  return {
    samplePeak,
    samplePeakDb: toDb(samplePeak),
    truePeak,
    truePeakDb: toDb(truePeak),
    truePeakClips: truePeak > 1,
  };
}

/** Four-times windowed-sinc inspection for inter-sample clipping warnings. */
export function analyzeTruePeak(
  channels: readonly Float32Array[],
  oversampleFactor = DEFAULT_OVERSAMPLE_FACTOR,
  onProgress?: PostProcessProgress,
): PeakAnalysis {
  const factor = normalizeOversampleFactor(oversampleFactor);
  const samplePeak = scanSamplePeak(channels, (fraction) => {
    onProgress?.(fraction * 0.2);
  });
  const truePeak = scanIntersamplePeak(
    channels,
    factor,
    samplePeak,
    (fraction) => {
      onProgress?.(0.2 + fraction * 0.8);
    },
  );
  return makePeakAnalysis(samplePeak, truePeak);
}

function assertNormalizeTarget(targetDb: NormalizeTargetDb): void {
  if (targetDb !== "off" && targetDb !== -1 && targetDb !== -0.3) {
    throw new Error("Unsupported normalization target.");
  }
}

function resolveGain(sourcePeak: number, targetDb: NormalizeTargetDb): number {
  if (targetDb === "off" || sourcePeak === 0) return 1;
  return Math.pow(10, targetDb / 20) / sourcePeak;
}

function applyGain(
  source: readonly Float32Array[],
  destination: readonly Float32Array[],
  gain: number,
  onProgress?: PostProcessProgress,
): void {
  const total = totalSamples(source);
  let completed = 0;
  let lastReported = 0;
  onProgress?.(0);

  for (let channelIndex = 0; channelIndex < source.length; channelIndex += 1) {
    const input = source[channelIndex];
    const output = destination[channelIndex];
    if (!input || !output) continue;
    for (let index = 0; index < input.length; index += 1) {
      output[index] = finiteSample(input[index]) * gain;
      completed += 1;
      if (completed - lastReported >= PROGRESS_SAMPLE_INTERVAL) {
        lastReported = completed;
        onProgress?.(total > 0 ? completed / total : 1);
      }
    }
  }

  onProgress?.(1);
}

function finishNormalization(
  source: readonly Float32Array[],
  destination: Float32Array[],
  targetDb: NormalizeTargetDb,
  onProgress?: PostProcessProgress,
): NormalizedChannels {
  assertNormalizeTarget(targetDb);
  const sourcePeak = scanSamplePeak(source, (fraction) => {
    onProgress?.(fraction * 0.15);
  });
  const appliedGain = resolveGain(sourcePeak, targetDb);
  applyGain(source, destination, appliedGain, (fraction) => {
    onProgress?.(0.15 + fraction * 0.2);
  });
  const samplePeak = sourcePeak * Math.abs(appliedGain);
  const truePeak = scanIntersamplePeak(
    destination,
    DEFAULT_OVERSAMPLE_FACTOR,
    samplePeak,
    (fraction) => {
      onProgress?.(0.35 + fraction * 0.65);
    },
  );

  return {
    channels: destination,
    appliedGain,
    analysis: makePeakAnalysis(samplePeak, truePeak),
  };
}

/** Copy, normalize, and inspect channels without mutating the caller's data. */
export function normalizeChannels(
  source: readonly Float32Array[],
  targetDb: NormalizeTargetDb,
  onProgress?: PostProcessProgress,
): NormalizedChannels {
  const destination = source.map((channel) => new Float32Array(channel.length));
  return finishNormalization(source, destination, targetDb, onProgress);
}

/**
 * Memory-bounded worker variant. Call only with buffers owned by the worker,
 * because the transferred channel arrays are normalized in place.
 */
export function normalizeChannelsInPlace(
  channels: Float32Array[],
  targetDb: NormalizeTargetDb,
  onProgress?: PostProcessProgress,
): NormalizedChannels {
  return finishNormalization(channels, channels, targetDb, onProgress);
}
