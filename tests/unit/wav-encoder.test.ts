import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  encodeWavChannels,
  encodeWavInWorker,
  processAndEncodeWavInWorker,
  type WavEncoderWorkerResponse,
} from "@/audio/render/wavEncoder";

interface RiffChunk {
  dataOffset: number;
  size: number;
}

function ascii(buffer: ArrayBuffer, offset: number, length: number): string {
  return String.fromCharCode(...new Uint8Array(buffer, offset, length));
}

function findChunk(buffer: ArrayBuffer, id: string): RiffChunk | null {
  const view = new DataView(buffer);
  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const chunkId = ascii(buffer, offset, 4);
    const size = view.getUint32(offset + 4, true);
    if (chunkId === id) return { dataOffset: offset + 8, size };
    offset += 8 + size + (size % 2);
  }
  return null;
}

function readInt24(view: DataView, offset: number): number {
  const unsigned =
    view.getUint8(offset) |
    (view.getUint8(offset + 1) << 8) |
    (view.getUint8(offset + 2) << 16);
  return unsigned & 0x800000 ? unsigned | ~0xffffff : unsigned;
}

function audioBufferFixture(
  channels: readonly Float32Array[],
  sampleRate = 48_000,
): AudioBuffer {
  return {
    numberOfChannels: channels.length,
    sampleRate,
    getChannelData: (channel: number) => channels[channel]!,
  } as unknown as AudioBuffer;
}

class FakeWorker {
  static instances: FakeWorker[] = [];

  onmessage: ((event: MessageEvent<WavEncoderWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postedMessage: unknown;
  transfer: Transferable[] = [];
  readonly terminate = vi.fn();

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this.postedMessage = message;
    this.transfer = transfer;
  }

  emit(message: WavEncoderWorkerResponse): void {
    this.onmessage?.({ data: message } as MessageEvent<WavEncoderWorkerResponse>);
  }
}

describe("WAV encoder", () => {
  beforeEach(() => {
    FakeWorker.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    { bitDepth: 16 as const, format: 1, bytes: 2, headerBytes: 44 },
    { bitDepth: 24 as const, format: 1, bytes: 3, headerBytes: 44 },
    { bitDepth: "32f" as const, format: 3, bytes: 4, headerBytes: 56 },
  ])(
    "writes valid $bitDepth RIFF chunks and interleaved payload",
    ({ bitDepth, format, bytes, headerBytes }) => {
      const encoded = encodeWavChannels(
        {
          channels: [new Float32Array([-1, 0.5]), new Float32Array([1, -0.5])],
          sampleRate: 48_000,
        },
        { bitDepth, dither: false },
      );
      const view = new DataView(encoded);
      const formatChunk = findChunk(encoded, "fmt ");
      const dataChunk = findChunk(encoded, "data");

      expect(ascii(encoded, 0, 4)).toBe("RIFF");
      expect(ascii(encoded, 8, 4)).toBe("WAVE");
      expect(view.getUint32(4, true)).toBe(encoded.byteLength - 8);
      expect(formatChunk).toEqual({ dataOffset: 20, size: 16 });
      expect(view.getUint16(formatChunk!.dataOffset, true)).toBe(format);
      expect(view.getUint16(formatChunk!.dataOffset + 2, true)).toBe(2);
      expect(view.getUint16(formatChunk!.dataOffset + 14, true)).toBe(
        bitDepth === "32f" ? 32 : bitDepth,
      );
      expect(dataChunk).toEqual({ dataOffset: headerBytes, size: 2 * 2 * bytes });
      expect(encoded.byteLength).toBe(headerBytes + 2 * 2 * bytes);
    },
  );

  it("writes exact 16-bit, 24-bit, and float sample extrema", () => {
    const samples = new Float32Array([-1, -0.5, 0, 0.5, 1]);
    const pcm16 = encodeWavChannels(
      { channels: [samples], sampleRate: 48_000 },
      { bitDepth: 16, dither: false },
    );
    const pcm24 = encodeWavChannels(
      { channels: [samples], sampleRate: 48_000 },
      { bitDepth: 24, dither: false },
    );
    const float32 = encodeWavChannels(
      { channels: [samples], sampleRate: 48_000 },
      { bitDepth: "32f" },
    );
    const pcm16View = new DataView(pcm16);
    const pcm24View = new DataView(pcm24);
    const floatView = new DataView(float32);
    const pcm16Offset = findChunk(pcm16, "data")!.dataOffset;
    const pcm24Offset = findChunk(pcm24, "data")!.dataOffset;
    const floatOffset = findChunk(float32, "data")!.dataOffset;

    expect(samples.map((_, index) => pcm16View.getInt16(pcm16Offset + index * 2, true))).toEqual(
      new Float32Array([-32768, -16384, 0, 16384, 32767]),
    );
    expect(samples.map((_, index) => readInt24(pcm24View, pcm24Offset + index * 3))).toEqual(
      new Float32Array([-8388608, -4194304, 0, 4194304, 8388607]),
    );
    expect(samples.map((_, index) => floatView.getFloat32(floatOffset + index * 4, true))).toEqual(
      samples,
    );
  });

  it("adds the required float fact chunk and word-aligns odd PCM data", () => {
    const float32 = encodeWavChannels(
      { channels: [new Float32Array([0, 0])], sampleRate: 44_100 },
      { bitDepth: "32f" },
    );
    const fact = findChunk(float32, "fact");
    expect(fact).toEqual({ dataOffset: 44, size: 4 });
    expect(new DataView(float32).getUint32(fact!.dataOffset, true)).toBe(2);

    const pcm24 = encodeWavChannels(
      { channels: [new Float32Array([0])], sampleRate: 44_100 },
      { bitDepth: 24 },
    );
    expect(findChunk(pcm24, "data")?.size).toBe(3);
    expect(pcm24.byteLength).toBe(48);
    expect(new Uint8Array(pcm24).at(-1)).toBe(0);
    expect(new DataView(pcm24).getUint32(4, true)).toBe(40);
  });

  it("applies deterministic TPDF dither to 16-bit silence by default", () => {
    const values = [1, 0, 1, 0];
    const encoded = encodeWavChannels(
      { channels: [new Float32Array([0, 0])], sampleRate: 44_100 },
      { bitDepth: 16, random: () => values.shift() ?? 0.5 },
    );
    const view = new DataView(encoded);
    const offset = findChunk(encoded, "data")!.dataOffset;

    expect(view.getInt16(offset, true)).toBe(1);
    expect(view.getInt16(offset + 2, true)).toBe(1);
  });

  it("rejects malformed payloads and reports one-second chunks", () => {
    expect(() =>
      encodeWavChannels(
        { channels: [new Float32Array(2), new Float32Array(3)], sampleRate: 48_000 },
      ),
    ).toThrow(/same frame count/);
    expect(() => encodeWavChannels({ channels: [], sampleRate: 48_000 })).toThrow(
      /at least one channel/,
    );
    expect(() =>
      encodeWavChannels({ channels: [new Float32Array(1)], sampleRate: 44_100.5 }),
    ).toThrow(/positive integer/);
    expect(() =>
      encodeWavChannels(
        { channels: [new Float32Array(1)], sampleRate: 48_000 },
        { bitDepth: 8 as 16 },
      ),
    ).toThrow(/Unsupported/);

    const progress = vi.fn();
    encodeWavChannels(
      { channels: [new Float32Array(9)], sampleRate: 4 },
      { dither: false },
      progress,
    );
    expect(progress.mock.calls.map(([fraction]) => fraction)).toEqual([
      0,
      4 / 9,
      8 / 9,
      1,
    ]);
  });

  it("transfers channel copies, relays progress, and terminates on completion", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const progress = vi.fn();
    const promise = encodeWavInWorker(
      audioBufferFixture([new Float32Array([0.25]), new Float32Array([-0.25])]),
      { bitDepth: 24, onProgress: progress },
    );
    const worker = FakeWorker.instances[0]!;

    expect(worker.transfer).toHaveLength(2);
    expect(worker.transfer.every((item) => item instanceof ArrayBuffer)).toBe(true);
    expect(worker.postedMessage).toMatchObject({
      type: "encode",
      sampleRate: 48_000,
      options: { bitDepth: 24, analyzeTruePeak: false },
    });
    worker.emit({ type: "progress", fraction: 0.4 });
    worker.emit({
      type: "complete",
      buffer: new ArrayBuffer(44),
      appliedGain: 1,
    });

    const blob = await promise;
    expect(blob.type).toBe("audio/wav");
    expect(blob.size).toBe(44);
    expect(progress.mock.calls.map(([fraction]) => fraction)).toEqual([0, 0.4, 1]);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.onmessage).toBeNull();
  });

  it("returns worker normalization analysis in the same operation", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const promise = processAndEncodeWavInWorker(
      audioBufferFixture([new Float32Array([0.5])]),
      { normalize: -1 },
    );
    const worker = FakeWorker.instances[0]!;
    const analysis = {
      samplePeak: 0.891,
      samplePeakDb: -1,
      truePeak: 0.9,
      truePeakDb: -0.915,
      truePeakClips: false,
    };

    expect(worker.postedMessage).toMatchObject({
      options: { normalize: -1, analyzeTruePeak: true },
    });
    worker.emit({
      type: "complete",
      buffer: new ArrayBuffer(44),
      appliedGain: 1.782,
      analysis,
    });

    await expect(promise).resolves.toMatchObject({ appliedGain: 1.782, analysis });
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it("terminates and rejects with AbortError when cancelled", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const controller = new AbortController();
    const promise = encodeWavInWorker(
      audioBufferFixture([new Float32Array([0])]),
      { signal: controller.signal },
    );
    const worker = FakeWorker.instances[0]!;

    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.onmessage).toBeNull();
  });

  it("does not post buffers when the initial progress observer cancels", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const controller = new AbortController();
    const promise = encodeWavInWorker(
      audioBufferFixture([new Float32Array([0])]),
      {
        signal: controller.signal,
        onProgress: () => controller.abort(),
      },
    );
    const worker = FakeWorker.instances[0]!;

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(worker.postedMessage).toBeUndefined();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it("terminates when posting transferable data fails", async () => {
    class ThrowingWorker extends FakeWorker {
      override postMessage(): void {
        throw new DOMException("clone failed", "DataCloneError");
      }
    }
    vi.stubGlobal("Worker", ThrowingWorker);

    const promise = encodeWavInWorker(audioBufferFixture([new Float32Array([0])]));
    const worker = FakeWorker.instances[0]!;

    await expect(promise).rejects.toMatchObject({ name: "DataCloneError" });
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});
