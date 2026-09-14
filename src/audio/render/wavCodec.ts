export type WavBitDepth = 16 | 24 | "32f";

export interface WavEncodingOptions {
  bitDepth?: WavBitDepth;
  /** TPDF dither is meaningful for integer PCM and defaults to on for 16-bit. */
  dither?: boolean;
  /** Injectable for deterministic codec tests. Worker callers should omit it. */
  random?: () => number;
}

export interface WavChannelPayload {
  channels: Float32Array[];
  sampleRate: number;
}

const PCM_HEADER_BYTES = 44;
const FLOAT_HEADER_BYTES = 56;
const UINT16_MAX = 0xffff;
const UINT32_MAX = 0xffff_ffff;

function bytesPerSampleFor(bitDepth: WavBitDepth): number {
  return bitDepth === 24 ? 3 : bitDepth === "32f" ? 4 : 2;
}

function isWavBitDepth(value: unknown): value is WavBitDepth {
  return value === 16 || value === 24 || value === "32f";
}

function clampSample(value: number): number {
  return Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0));
}

function writeString(view: DataView, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

function writePcm24(view: DataView, offset: number, sample: number): void {
  const scaled = sample < 0 ? sample * 0x800000 : sample * 0x7fffff;
  const value = Math.max(-0x800000, Math.min(0x7fffff, Math.round(scaled)));
  view.setUint8(offset, value & 0xff);
  view.setUint8(offset + 1, (value >> 8) & 0xff);
  view.setUint8(offset + 2, (value >> 16) & 0xff);
}

function validatePayload(
  payload: WavChannelPayload,
  bitDepth: WavBitDepth,
): {
  channelCount: number;
  frameCount: number;
  bytesPerSample: number;
  dataBytes: number;
  dataPaddingBytes: number;
  headerBytes: number;
} {
  if (!isWavBitDepth(bitDepth)) {
    throw new Error("Unsupported WAV bit depth.");
  }
  if (!Number.isInteger(payload.sampleRate) || payload.sampleRate <= 0) {
    throw new Error("WAV sample rate must be a positive integer.");
  }
  if (payload.channels.length === 0) {
    throw new Error("WAV encoding requires at least one channel.");
  }

  const channelCount = payload.channels.length;
  const frameCount = payload.channels[0]?.length ?? 0;
  if (!payload.channels.every((channel) => channel.length === frameCount)) {
    throw new Error("All WAV channels must contain the same frame count.");
  }

  const bytesPerSample = bytesPerSampleFor(bitDepth);
  const blockAlign = channelCount * bytesPerSample;
  const byteRate = payload.sampleRate * blockAlign;
  if (channelCount > UINT16_MAX || blockAlign > UINT16_MAX) {
    throw new Error("WAV channel count exceeds the RIFF format limit.");
  }
  if (!Number.isSafeInteger(byteRate) || byteRate > UINT32_MAX) {
    throw new Error("WAV byte rate exceeds the RIFF format limit.");
  }

  const dataBytes = frameCount * blockAlign;
  const dataPaddingBytes = dataBytes % 2;
  const headerBytes = bitDepth === "32f" ? FLOAT_HEADER_BYTES : PCM_HEADER_BYTES;
  const riffChunkSize = headerBytes + dataBytes + dataPaddingBytes - 8;
  if (
    !Number.isSafeInteger(dataBytes) ||
    dataBytes > UINT32_MAX ||
    riffChunkSize > UINT32_MAX
  ) {
    throw new Error("WAV audio data exceeds the 4 GiB RIFF size limit.");
  }

  return {
    channelCount,
    frameCount,
    bytesPerSample,
    dataBytes,
    dataPaddingBytes,
    headerBytes,
  };
}

/**
 * Encode de-interleaved channels into a RIFF/WAVE buffer.
 *
 * The implementation is deliberately free of DOM and Worker references so it
 * can be imported by the encoder worker without recursively bundling that
 * worker's entry module.
 */
export function encodeWavChannels(
  payload: WavChannelPayload,
  options: WavEncodingOptions = {},
  onProgress?: (fraction: number) => void,
): ArrayBuffer {
  const bitDepth = options.bitDepth ?? 16;
  const {
    channelCount,
    frameCount,
    bytesPerSample,
    dataBytes,
    dataPaddingBytes,
    headerBytes,
  } = validatePayload(payload, bitDepth);
  const buffer = new ArrayBuffer(headerBytes + dataBytes + dataPaddingBytes);
  const view = new DataView(buffer);
  const numericBitDepth = bitDepth === "32f" ? 32 : bitDepth;
  const blockAlign = channelCount * bytesPerSample;

  writeString(view, 0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  writeString(view, 8, "WAVE");
  writeString(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === "32f" ? 3 : 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, payload.sampleRate, true);
  view.setUint32(28, payload.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, numericBitDepth, true);

  let dataOffset: number;
  if (bitDepth === "32f") {
    writeString(view, 36, "fact");
    view.setUint32(40, 4, true);
    view.setUint32(44, frameCount, true);
    writeString(view, 48, "data");
    view.setUint32(52, dataBytes, true);
    dataOffset = FLOAT_HEADER_BYTES;
  } else {
    writeString(view, 36, "data");
    view.setUint32(40, dataBytes, true);
    dataOffset = PCM_HEADER_BYTES;
  }

  const random = options.random ?? Math.random;
  const shouldDither = bitDepth !== "32f" && (options.dither ?? bitDepth === 16);
  const quantizationSteps = bitDepth === 24 ? 0x800000 : 0x8000;
  const progressIntervalFrames = Math.max(1, payload.sampleRate);
  let offset = dataOffset;

  onProgress?.(0);
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
      const channel = payload.channels[channelIndex];
      let sample = clampSample(channel?.[frame] ?? 0);
      if (shouldDither) {
        // The difference of two independent uniforms is triangular and spans
        // exactly one quantizer step in either direction.
        sample = clampSample(sample + (random() - random()) / quantizationSteps);
      }

      if (bitDepth === "32f") {
        view.setFloat32(offset, sample, true);
      } else if (bitDepth === 24) {
        writePcm24(view, offset, sample);
      } else {
        const scaled = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        view.setInt16(
          offset,
          Math.max(-0x8000, Math.min(0x7fff, Math.round(scaled))),
          true,
        );
      }
      offset += bytesPerSample;
    }
    if ((frame + 1) % progressIntervalFrames === 0 && frame + 1 < frameCount) {
      onProgress?.((frame + 1) / frameCount);
    }
  }

  onProgress?.(1);
  return buffer;
}
