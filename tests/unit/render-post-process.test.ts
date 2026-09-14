import { describe, expect, it, vi } from "vitest";
import {
  analyzeTruePeak,
  normalizeChannels,
  normalizeChannelsInPlace,
} from "@/audio/render/postProcess";

describe("render post processing", () => {
  it.each([-1, -0.3] as const)("normalizes the sample peak to %s dBFS", (target) => {
    const result = normalizeChannels([new Float32Array([-0.25, 0.5])], target);
    const expected = Math.pow(10, target / 20);

    expect(result.analysis.samplePeak).toBeCloseTo(expected, 6);
    expect(result.channels[0]?.[0]).toBeCloseTo(-expected / 2, 6);
  });

  it("leaves samples unchanged when normalization is off", () => {
    const source = new Float32Array([-0.25, 0.5]);
    const result = normalizeChannels([source], "off");

    expect(result.appliedGain).toBe(1);
    expect([...result.channels[0]!]).toEqual([...source]);
    expect(result.channels[0]).not.toBe(source);
  });

  it("reports peak values and clipping without mutating its input", () => {
    const source = new Float32Array([0, 1.1, 0]);
    const analysis = analyzeTruePeak([source], 4);

    expect(analysis.samplePeak).toBeCloseTo(1.1, 6);
    expect(analysis.truePeak).toBeGreaterThanOrEqual(analysis.samplePeak);
    expect(analysis.truePeakClips).toBe(true);
    expect([...source]).toEqual([0, expect.closeTo(1.1, 6), 0]);
  });

  it("detects a four-times oversampled inter-sample clip", () => {
    const analysis = analyzeTruePeak(
      [new Float32Array([0, 0.95, 0.95, 0])],
      4,
    );

    expect(analysis.samplePeak).toBeCloseTo(0.95, 6);
    expect(analysis.truePeak).toBeGreaterThan(1);
    expect(analysis.truePeakClips).toBe(true);
  });

  it("sanitizes non-finite samples and handles silence", () => {
    const dirty = normalizeChannels(
      [new Float32Array([Number.NaN, Number.POSITIVE_INFINITY, -Infinity, 0.25])],
      "off",
    );
    const silent = normalizeChannels([new Float32Array(8)], -1);

    expect([...dirty.channels[0]!]).toEqual([0, 0, 0, 0.25]);
    expect(dirty.analysis.samplePeak).toBe(0.25);
    expect(silent.appliedGain).toBe(1);
    expect(silent.analysis.samplePeakDb).toBe(Number.NEGATIVE_INFINITY);
  });

  it("offers an in-place worker path with monotonic progress", () => {
    const channels = [new Float32Array([-0.5, 0.25, 0.5])];
    const progress = vi.fn();
    const result = normalizeChannelsInPlace(channels, -0.3, progress);
    const fractions = progress.mock.calls.map(([fraction]) => fraction as number);

    expect(result.channels[0]).toBe(channels[0]);
    expect(result.analysis.samplePeakDb).toBeCloseTo(-0.3, 5);
    expect(fractions[0]).toBe(0);
    expect(fractions.at(-1)).toBe(1);
    expect(fractions.every((value, index) => index === 0 || value >= fractions[index - 1]!)).toBe(true);
  });

  it("rejects unknown runtime normalization targets", () => {
    expect(() =>
      normalizeChannels([new Float32Array([0.5])], -6 as -1),
    ).toThrow(/Unsupported normalization/);
  });
});
