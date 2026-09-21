import { afterEach, describe, expect, it } from "vitest";
import { createManualClock } from "@/audio/clock";
import { scheduleCountInMetronome } from "@/audio/metronome";
import {
  configurePositionBus,
  getPositionBeats,
  setPositionPlayingAt,
  subscribePositionDiscontinuity,
} from "@/audio/positionBus";
import { collectFinished, panic } from "@/audio/voiceManager";
import { createFakeAudioContext } from "../helpers/fakeAudioContext";

describe("audio recording transport anchor", () => {
  afterEach(() => {
    panic();
    collectFinished(1_000_000);
  });

  it("anchors a late JavaScript callback to the exact scheduled context time", () => {
    const clock = createManualClock(10.1);
    configurePositionBus(clock, 120, { enabled: false, startBeat: 0, endBeat: 16 }, false);
    const events: { ctxTime: number; beat: number; reason: string }[] = [];
    const unsubscribe = subscribePositionDiscontinuity((event) => events.push(event));

    setPositionPlayingAt(10, 8);
    expect(getPositionBeats()).toBeCloseTo(8.2);
    expect(events.at(-1)).toEqual({ reason: "play", ctxTime: 10, beat: 8 });
    clock.advance(0.9);
    expect(getPositionBeats()).toBeCloseTo(10);
    unsubscribe();
  });

  it("uses the shared metronome voice factory for a cancellable 6/8 count-in", () => {
    const context = createFakeAudioContext();
    const destination = context.createGain();
    const clicks = scheduleCountInMetronome({
      ctx: context.asAudioContext(),
      destination,
      startCtxTime: 2,
      bars: 2,
      timeSig: [6, 8],
      bpm: 120,
      sessionId: "take",
    });

    expect(clicks).toHaveLength(12);
    expect(context.oscillators.map((oscillator) => oscillator.startCalls[0]?.when)).toEqual([
      2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5,
    ]);
    expect(context.oscillators.map((oscillator) => oscillator.frequency.value)).toEqual([
      1_000, 800, 800, 800, 800, 800, 1_000, 800, 800, 800, 800, 800,
    ]);
    clicks[0]?.cancel();
    expect(context.oscillators[0]?.stopCalls).toHaveLength(2);
  });
});
