import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engine } from "@/audio/engine";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import {
  seek,
  subscribePositionDiscontinuity,
} from "@/audio/positionBus";
import {
  clearProducers,
  resyncScheduleAt,
  startScheduler,
  stopScheduler,
} from "@/audio/scheduler";
import { clearAudioPlayback, installClipScheduler } from "@/audio/clipScheduler";
import { handlePlaybackDiscontinuity } from "@/audio/playbackLifecycle";
import { startTransportClock, stopTransportClock } from "@/audio/transport";
import { getOrCreateInstrument } from "@/audio/instruments/hosting";
import { useLauncherStore } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import type { Step } from "@/model/note";
import { createFakeAudioContext, type FakeAudioContext } from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

vi.mock("@/audio/instruments/hosting", () => ({
  getOrCreateInstrument: vi.fn(),
}));

function makeOneHitPattern(): Step[][] {
  const steps = Array.from({ length: 8 }, () =>
    Array.from({ length: 16 }, () => ({ on: false, velocity: 0.8, micro: 0 })),
  );
  const firstRow = steps[0];
  if (!firstRow) throw new Error("pattern fixture must have a first row");
  firstRow[0] = { on: true, velocity: 1, micro: 0 };
  return steps;
}

describe("scheduler loop and replay regression", () => {
  let context: FakeAudioContext;
  let clock: ManualAudioClock;
  let removeClipProducer: (() => void) | null;
  let removeLifecycle: (() => void) | null;
  const trigger = vi.fn<(row: number, velocity: number, when: number) => void>();

  beforeEach(() => {
    stopScheduler();
    stopTransportClock();
    clearProducers();
    clearAudioPlayback();
    trigger.mockReset();
    removeClipProducer = null;
    removeLifecycle = null;

    context = createFakeAudioContext();
    clock = createManualClock();
    engine.ctx = context.asAudioContext();
    engine.bus = context.createGain();
    engine.master = context.createGain();

    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "drums",
            type: "drum",
            clips: [
              {
                id: "beat",
                type: "pattern",
                lengthBeats: 4,
                steps: makeOneHitPattern(),
              },
            ],
          },
        ],
      }),
    });
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      loop: { enabled: false, startBeat: 0, endBeat: 4 },
      metronomeOn: false,
    });
    seek(0);
    useLauncherStore.getState().clear();

    vi.mocked(getOrCreateInstrument).mockReturnValue({
      kind: "drumSampler",
      impl: {
        output: context.createGain(),
        trigger,
        load: async () => undefined,
        dispose: vi.fn(),
        voices: [],
      },
    });
  });

  afterEach(() => {
    removeClipProducer?.();
    stopScheduler();
    stopTransportClock();
    removeLifecycle?.();
    clearProducers();
    clearAudioPlayback();
    engine.ctx = null;
    engine.bus = null;
    engine.master = null;
  });

  function start(): void {
    removeLifecycle = subscribePositionDiscontinuity((event) =>
      handlePlaybackDiscontinuity(event, (ctxTime) =>
        resyncScheduleAt(ctxTime, clock),
      ),
    );
    startTransportClock(clock);
    removeClipProducer = installClipScheduler();
    startScheduler(clock);
    useTransportStore.getState().play();
  }

  function runFor(seconds: number): void {
    const intervalSeconds = 0.025;
    const wholeTicks = Math.ceil(seconds / intervalSeconds);
    for (let tick = 0; tick < wholeTicks; tick += 1) {
      context.advance(intervalSeconds);
      clock.advance(intervalSeconds);
    }
  }

  it("re-triggers a pattern after stop, seek, and replay", () => {
    start();
    runFor(0.025);
    expect(trigger).toHaveBeenCalledTimes(1);

    useTransportStore.getState().stop();
    seek(0);
    useTransportStore.getState().play();
    runFor(0.025);

    expect(trigger).toHaveBeenCalledTimes(2);
  });

  it("re-triggers the pattern on every natural loop wrap", () => {
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 1 },
    });
    start();

    runFor(3.55);

    expect(trigger).toHaveBeenCalledTimes(8);
  });
});
