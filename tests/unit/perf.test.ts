import { beforeEach, describe, expect, it } from "vitest";
import {
  FrameTimeHistogram,
  getPerformanceSnapshot,
  getRenderCounts,
  isPerfOverlayEnabled,
  recordRender,
  resetPerformanceMetrics,
} from "@/lib/perf";

describe("performance instrumentation", () => {
  beforeEach(() => {
    resetPerformanceMetrics();
  });

  it("reports rolling FPS, p95 frame time, and histogram buckets", () => {
    const histogram = new FrameTimeHistogram(10);
    histogram.recordFrame(0);
    for (const frameTime of [5, 11, 18, 26, 35]) histogram.recordFrame(frameTime);

    const snapshot = histogram.snapshot();
    expect(snapshot.sampleCount).toBe(5);
    expect(snapshot.fps).toBeCloseTo(1000 / 7, 5);
    expect(snapshot.frameP95Ms).toBe(9);
    expect(histogram.buckets().reduce((sum, bucket) => sum + bucket.count, 0)).toBe(5);
  });

  it("ignores background-sized frame gaps", () => {
    const histogram = new FrameTimeHistogram();
    histogram.recordFrame(0);
    histogram.recordFrame(16);
    histogram.recordFrame(2_000);
    expect(histogram.snapshot().sampleCount).toBe(1);
  });

  it("tracks render counts by label and gates the overlay to development", () => {
    recordRender("Mixer");
    recordRender("Mixer");
    recordRender("TopBar");

    expect(getPerformanceSnapshot().rerenderCount).toBe(3);
    expect(getRenderCounts().get("Mixer")).toBe(2);
    expect(isPerfOverlayEnabled("?perf=1", true)).toBe(true);
    expect(isPerfOverlayEnabled("?perf=0", true)).toBe(false);
    expect(isPerfOverlayEnabled("?perf=1", false)).toBe(false);
  });
});
