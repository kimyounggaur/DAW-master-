import { beforeEach, describe, expect, it, vi } from "vitest";
import { createManualClock } from "@/audio/clock";
import { runSchedulerTick, stopScheduler } from "@/audio/scheduler";
import { scheduleDedupe } from "@/audio/scheduleDedupe";
import { collectFinished } from "@/audio/voiceManager";
import { useTransportStore } from "@/state/transportStore";

vi.mock("@/audio/scheduleDedupe", () => ({
  scheduleDedupe: { clear: vi.fn(), tick: vi.fn() },
}));

vi.mock("@/audio/voiceManager", () => ({
  collectFinished: vi.fn(),
  panic: vi.fn(),
}));

describe("scheduler maintenance", () => {
  beforeEach(() => {
    stopScheduler();
    vi.mocked(scheduleDedupe.tick).mockReset();
    vi.mocked(collectFinished).mockReset();
    useTransportStore.setState({ isPlaying: false });
  });

  it("collects dedupe entries and finished voices on every tick", () => {
    const clock = createManualClock(3.5);

    runSchedulerTick(clock);
    clock.advance(0.025);
    runSchedulerTick(clock);

    expect(scheduleDedupe.tick).toHaveBeenNthCalledWith(1, 3.5);
    expect(scheduleDedupe.tick).toHaveBeenNthCalledWith(2, 3.525);
    expect(collectFinished).toHaveBeenNthCalledWith(1, 3.5);
    expect(collectFinished).toHaveBeenNthCalledWith(2, 3.525);
  });
});
