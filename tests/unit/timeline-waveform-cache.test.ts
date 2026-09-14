import { describe, expect, it } from "vitest";
import type { PeakData } from "@/audio/render/peaks";
import {
  WaveformCanvasCache,
  bucketWaveformHeight,
  bucketWaveformZoom,
  getVisibleWaveformRange,
  waveformCacheKey,
} from "@/ui/timeline/waveformCanvasCache";

const PEAKS: PeakData = {
  duration: 1,
  sampleRate: 8,
  levels: [
    {
      ratio: 1,
      min: new Float32Array(8).fill(-0.5),
      max: new Float32Array(8).fill(0.5),
    },
  ],
};

function makeCanvasFactory() {
  return (width: number, height: number): HTMLCanvasElement => {
    const context = {
      clearRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      strokeStyle: "",
      lineWidth: 1,
    };
    return {
      width,
      height,
      getContext: () => context,
    } as unknown as HTMLCanvasElement;
  };
}

describe("timeline waveform canvas cache", () => {
  it("uses the documented sample, zoom, and height cache key", () => {
    const zoomBucket = bucketWaveformZoom(21);
    const heightBucket = bucketWaveformHeight(30);
    expect(zoomBucket).toBe(24);
    expect(heightBucket).toBe(32);
    expect(waveformCacheKey("kick", zoomBucket, heightBucket)).toBe("kick:24:32");
  });

  it("evicts the least-recently-used surface", () => {
    const cache = new WaveformCanvasCache(2, makeCanvasFactory());
    expect(cache.get("a", PEAKS, 8, 8)).not.toBeNull();
    expect(cache.get("b", PEAKS, 8, 8)).not.toBeNull();
    expect(cache.get("a", PEAKS, 8, 8)).not.toBeNull();
    expect(cache.get("c", PEAKS, 8, 8)).not.toBeNull();
    expect(cache.keys()).toEqual(["a:8:8", "c:8:8"]);
  });

  it("maps offset, trim, and fast varispeed to the visible source interval", () => {
    const range = getVisibleWaveformRange(
      { offsetBeats: 2, lengthBeats: 4, pitchSemitones: 12 },
      120,
      10,
    );
    expect(range).toEqual({
      sourceOffsetSeconds: 1,
      sourceDurationSeconds: 2,
      audibleDurationSeconds: 1,
      playbackRate: 2,
    });
  });

  it("shows only the source consumed by a slow clip before its visible end", () => {
    const range = getVisibleWaveformRange(
      { offsetBeats: 2, lengthBeats: 4, pitchSemitones: -12 },
      120,
      10,
    );
    expect(range?.sourceOffsetSeconds).toBe(1);
    expect(range?.sourceDurationSeconds).toBe(1);
    expect(range?.audibleDurationSeconds).toBe(2);
    expect(range?.playbackRate).toBe(0.5);
  });

  it("clamps a trimmed clip at the end of the decoded sample", () => {
    const range = getVisibleWaveformRange(
      { offsetBeats: 2, lengthBeats: 8, pitchSemitones: 0 },
      120,
      1.5,
    );
    expect(range?.sourceOffsetSeconds).toBe(1);
    expect(range?.sourceDurationSeconds).toBe(0.5);
    expect(range?.audibleDurationSeconds).toBe(0.5);
  });
});
