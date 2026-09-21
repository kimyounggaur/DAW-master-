import {
  encodeWavChannels,
  type WavBitDepth,
  type WavChannelPayload,
  type WavEncodingOptions,
} from "./wavCodec";
import { normalizeChannelsInPlace, type NormalizeTargetDb, type PeakAnalysis } from "./postProcess";

export { encodeWavChannels } from "./wavCodec";
export type { WavBitDepth, WavChannelPayload, WavEncodingOptions } from "./wavCodec";

export interface WavWorkerOptions extends Omit<WavEncodingOptions, "random"> {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** Reject instead of running the CPU-heavy codec on the UI thread. */
  requireWorker?: boolean;
}

export interface ProcessAndEncodeWavOptions extends WavWorkerOptions {
  /** Sample-peak normalization. Defaults to off. */
  normalize?: NormalizeTargetDb;
}

export interface ProcessedWav {
  blob: Blob;
  appliedGain: number;
  analysis: PeakAnalysis;
}

interface WorkerCodecOptions {
  bitDepth?: WavBitDepth;
  dither?: boolean;
  normalize?: NormalizeTargetDb;
  analyzeTruePeak: boolean;
}

export interface WavEncoderWorkerRequest {
  type: "encode";
  channels: Float32Array[];
  sampleRate: number;
  options: WorkerCodecOptions;
}

export interface WavEncoderWorkerProgress {
  type: "progress";
  fraction: number;
}

export interface WavEncoderWorkerComplete {
  type: "complete";
  buffer: ArrayBuffer;
  appliedGain: number;
  analysis?: PeakAnalysis;
}

export interface WavEncoderWorkerError {
  type: "error";
  message: string;
}

export type WavEncoderWorkerResponse =
  | WavEncoderWorkerProgress
  | WavEncoderWorkerComplete
  | WavEncoderWorkerError;

interface WorkerRunOptions extends WavWorkerOptions {
  normalize: NormalizeTargetDb;
  analyzeTruePeak: boolean;
}

interface EncodedResult {
  buffer: ArrayBuffer;
  appliedGain: number;
  analysis?: PeakAnalysis;
}

function notifyProgress(
  callback: ((fraction: number) => void) | undefined,
  fraction: number,
): void {
  if (!callback) return;
  try {
    callback(Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0)));
  } catch {
    // Progress observers must not take ownership of the worker lifecycle.
  }
}

export function copyAudioBufferChannels(buffer: AudioBuffer): WavChannelPayload {
  return {
    channels: Array.from({ length: buffer.numberOfChannels }, (_, channel) =>
      buffer.getChannelData(channel).slice(),
    ),
    sampleRate: buffer.sampleRate,
  };
}

/** Synchronous codec fallback, useful in tests and browsers without Worker support. */
export function encodeWav(buffer: AudioBuffer, options: WavEncodingOptions = {}): Blob {
  return new Blob([encodeWavChannels(copyAudioBufferChannels(buffer), options)], {
    type: "audio/wav",
  });
}

function abortError(): DOMException {
  return new DOMException("WAV encoding was cancelled.", "AbortError");
}

function makeWorkerCodecOptions(options: WorkerRunOptions): WorkerCodecOptions {
  const codecOptions: WorkerCodecOptions = {
    analyzeTruePeak: options.analyzeTruePeak,
  };
  if (options.bitDepth !== undefined) codecOptions.bitDepth = options.bitDepth;
  if (options.dither !== undefined) codecOptions.dither = options.dither;
  if (options.analyzeTruePeak) codecOptions.normalize = options.normalize;
  return codecOptions;
}

function runSynchronously(buffer: AudioBuffer, options: WorkerRunOptions): EncodedResult {
  const payload = copyAudioBufferChannels(buffer);
  let appliedGain = 1;
  let analysis: PeakAnalysis | undefined;
  const report = (fraction: number): void => {
    notifyProgress(options.onProgress, fraction);
    if (options.signal?.aborted) throw abortError();
  };

  if (options.analyzeTruePeak) {
    const processed = normalizeChannelsInPlace(payload.channels, options.normalize, (fraction) =>
      report(fraction * 0.75),
    );
    appliedGain = processed.appliedGain;
    analysis = processed.analysis;
  }

  const encoded = encodeWavChannels(payload, options, (fraction) => {
    const mapped = options.analyzeTruePeak ? 0.75 + fraction * 0.25 : fraction;
    report(mapped);
  });
  return analysis ? { buffer: encoded, appliedGain, analysis } : { buffer: encoded, appliedGain };
}

/**
 * Run one disposable encoder worker. The input channel copies and encoded RIFF
 * buffer are transferred rather than cloned. Every settle path removes the
 * abort listener, detaches message handlers, and terminates the worker.
 */
function runEncoderWorker(buffer: AudioBuffer, options: WorkerRunOptions): Promise<EncodedResult> {
  if (options.signal?.aborted) return Promise.reject(abortError());
  if (typeof Worker === "undefined") {
    if (options.requireWorker) {
      return Promise.reject(new Error("WAV encoding requires a Web Worker."));
    }
    return Promise.resolve().then(() => {
      if (options.signal?.aborted) throw abortError();
      return runSynchronously(buffer, options);
    });
  }

  let worker: Worker;
  try {
    worker = new Worker(new URL("../../workers/wavEncoder.worker.ts", import.meta.url), {
      type: "module",
      name: "flowdaw-wav-encoder",
    });
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error("Unable to start the WAV encoder worker."),
    );
  }

  let payload: WavChannelPayload;
  try {
    payload = copyAudioBufferChannels(buffer);
  } catch (error) {
    worker.terminate();
    return Promise.reject(error);
  }

  return new Promise<EncodedResult>((resolve, reject) => {
    let settled = false;
    let lastProgress = -1;

    const cleanup = (): void => {
      options.signal?.removeEventListener("abort", onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    };
    const resolveOnce = (value: EncodedResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const rejectOnce = (reason: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(reason);
    };
    const onAbort = (): void => rejectOnce(abortError());
    const reportProgress = (fraction: number): void => {
      const next = Math.max(
        lastProgress,
        Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0)),
      );
      if (next === lastProgress) return;
      lastProgress = next;
      notifyProgress(options.onProgress, next);
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });
    worker.onerror = (event) => {
      rejectOnce(new Error(event.message || "WAV encoder worker failed."));
    };
    worker.onmessageerror = () => {
      rejectOnce(new Error("WAV encoder worker returned unreadable data."));
    };
    worker.onmessage = (event: MessageEvent<WavEncoderWorkerResponse>) => {
      const response = event.data;
      if (response.type === "progress") {
        reportProgress(response.fraction);
        return;
      }
      if (response.type === "error") {
        rejectOnce(new Error(response.message));
        return;
      }
      reportProgress(1);
      const result: EncodedResult = {
        buffer: response.buffer,
        appliedGain: response.appliedGain,
      };
      if (response.analysis) result.analysis = response.analysis;
      resolveOnce(result);
    };

    const request: WavEncoderWorkerRequest = {
      type: "encode",
      channels: payload.channels,
      sampleRate: payload.sampleRate,
      options: makeWorkerCodecOptions(options),
    };
    try {
      reportProgress(0);
      if (settled) return;
      worker.postMessage(
        request,
        payload.channels.map((channel) => channel.buffer),
      );
    } catch (error) {
      rejectOnce(error);
    }
  });
}

/** Encode away from the main thread and return a Blob without creating a URL. */
export async function encodeWavInWorker(
  buffer: AudioBuffer,
  options: WavWorkerOptions = {},
): Promise<Blob> {
  const result = await runEncoderWorker(buffer, {
    ...options,
    normalize: "off",
    analyzeTruePeak: false,
  });
  return new Blob([result.buffer], { type: "audio/wav" });
}

/**
 * Encode already de-interleaved capture data through the same disposable WAV
 * worker. Channel data is copied before transfer so caller-owned take buffers
 * are never detached by the worker boundary.
 */
export function encodeWavChannelsInWorker(
  payload: Readonly<WavChannelPayload>,
  options: WavWorkerOptions = {},
): Promise<Blob> {
  const view = {
    numberOfChannels: payload.channels.length,
    sampleRate: payload.sampleRate,
    getChannelData: (channel: number): Float32Array => {
      const data = payload.channels[channel];
      if (!data) throw new RangeError(`channel ${channel} is out of range`);
      return data;
    },
  } as Pick<AudioBuffer, "numberOfChannels" | "sampleRate" | "getChannelData">;
  return encodeWavInWorker(view as AudioBuffer, options);
}

/**
 * Normalize, perform four-times true-peak analysis, and encode in one worker.
 * Callers own any Object URL they create from the returned Blob and must revoke it.
 */
export async function processAndEncodeWavInWorker(
  buffer: AudioBuffer,
  options: ProcessAndEncodeWavOptions = {},
): Promise<ProcessedWav> {
  const result = await runEncoderWorker(buffer, {
    ...options,
    normalize: options.normalize ?? "off",
    analyzeTruePeak: true,
  });
  if (!result.analysis) {
    throw new Error("WAV encoder worker omitted peak analysis.");
  }
  return {
    blob: new Blob([result.buffer], { type: "audio/wav" }),
    appliedGain: result.appliedGain,
    analysis: result.analysis,
  };
}
