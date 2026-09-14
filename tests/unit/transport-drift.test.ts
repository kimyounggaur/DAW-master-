import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import { startTransportClock, stopTransportClock } from "@/audio/transport";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { makeProject } from "../helpers/makeProject";

describe("transport clock drift baseline", () => {
  let clock: ManualAudioClock;

  beforeEach(() => {
    stopTransportClock();
    clock = createManualClock();

    useProjectStore.setState({ project: makeProject({ bpm: 120 }) });
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      positionBeats: 0,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      metronomeOn: false,
    });
  });

  afterEach(() => {
    stopTransportClock();
  });

  function advanceFrame(seconds: number): void {
    clock.advance(seconds);
  }

  it("is at 20 beats after ten seconds at 120 BPM", () => {
    startTransportClock(clock);
    useTransportStore.getState().play();

    for (let frame = 0; frame < 600; frame += 1) advanceFrame(1 / 60);

    expect(useTransportStore.getState().positionBeats).toBeCloseTo(20, 6);
  });

  it("does not jump when BPM changes during playback", () => {
    startTransportClock(clock);
    useTransportStore.getState().play();
    advanceFrame(1);
    const beforeChange = useTransportStore.getState().positionBeats;

    useProjectStore.getState().setBpm(140);

    expect(useTransportStore.getState().positionBeats).toBe(beforeChange);
    advanceFrame(1);
    expect(useTransportStore.getState().positionBeats).toBeCloseTo(
      beforeChange + 140 / 60,
      8,
    );
  });
});
