import { describe, expect, it } from "vitest";
import { encodeWavChannelsInWorker } from "@/audio/render/wavEncoder";

describe("recording WAV encoding", () => {
  it("encodes de-interleaved Float32 capture as IEEE float WAV", async () => {
    const blob = await encodeWavChannelsInWorker(
      {
        channels: [new Float32Array([-1, 0, 1])],
        sampleRate: 48_000,
      },
      { bitDepth: "32f", dither: false },
    );
    const view = new DataView(await blob.arrayBuffer());
    expect(blob.type).toBe("audio/wav");
    expect(view.getUint16(20, true)).toBe(3);
    expect(view.getUint16(34, true)).toBe(32);
    expect(view.getFloat32(56, true)).toBe(-1);
    expect(view.getFloat32(60, true)).toBe(0);
    expect(view.getFloat32(64, true)).toBe(1);
  });

  it("can prohibit the synchronous fallback for real recording sessions", async () => {
    await expect(
      encodeWavChannelsInWorker(
        { channels: [new Float32Array([0])], sampleRate: 48_000 },
        { bitDepth: "32f", requireWorker: true },
      ),
    ).rejects.toThrow("Web Worker");
  });
});
