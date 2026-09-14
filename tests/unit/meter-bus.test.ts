import { describe, expect, it, vi } from "vitest";
import { createMeterBus, type MeterReading } from "@/audio/meterBus";

describe("meter bus", () => {
  it("reads each track once per 30fps tick and fans out the same reading", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 1;
    const readings = new Map<string, MeterReading>([
      ["track-a", { rms: 0.2, peak: 0.4 }],
      ["track-b", { rms: 0.1, peak: 0.3 }],
    ]);
    const readTrack = vi.fn((trackId: string) =>
      readings.get(trackId) ?? { rms: 0, peak: 0 },
    );
    const bus = createMeterBus({
      requestFrame: (callback) => {
        const id = nextFrame;
        nextFrame += 1;
        frames.set(id, callback);
        return id;
      },
      cancelFrame: (id) => {
        frames.delete(id);
      },
      readTrack,
    });
    const runFrame = (time: number): void => {
      const entry = frames.entries().next().value as
        | [number, FrameRequestCallback]
        | undefined;
      expect(entry).toBeDefined();
      if (!entry) return;
      frames.delete(entry[0]);
      entry[1](time);
    };

    const first = vi.fn();
    const second = vi.fn();
    const third = vi.fn();
    const unsubscribeFirst = bus.subscribe("track-a", first);
    bus.subscribe("track-a", second);
    bus.subscribe("track-b", third);

    runFrame(0);
    expect(readTrack).toHaveBeenCalledTimes(2);
    expect(first).toHaveBeenCalledWith(readings.get("track-a"), 0);
    expect(second).toHaveBeenCalledWith(readings.get("track-a"), 0);
    expect(third).toHaveBeenCalledWith(readings.get("track-b"), 0);

    runFrame(16);
    expect(readTrack).toHaveBeenCalledTimes(2);
    runFrame(34);
    expect(readTrack).toHaveBeenCalledTimes(4);

    unsubscribeFirst();
    bus.dispose();
    expect(frames.size).toBe(0);
  });

  it("cancels the loop while inactive and resumes on demand", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 1;
    const readTrack = vi.fn(() => ({ rms: 0, peak: 0 }));
    const bus = createMeterBus({
      requestFrame: (callback) => {
        const id = nextFrame;
        nextFrame += 1;
        frames.set(id, callback);
        return id;
      },
      cancelFrame: (id) => {
        frames.delete(id);
      },
      readTrack,
    });

    bus.subscribe("track-a", () => undefined);
    expect(frames.size).toBe(1);
    bus.setActive(false);
    expect(frames.size).toBe(0);
    expect(bus.isActive()).toBe(false);

    bus.setActive(true);
    expect(frames.size).toBe(1);
    const entry = frames.entries().next().value as [number, FrameRequestCallback];
    frames.delete(entry[0]);
    entry[1](100);
    expect(readTrack).toHaveBeenCalledTimes(1);
    bus.dispose();
  });
});
