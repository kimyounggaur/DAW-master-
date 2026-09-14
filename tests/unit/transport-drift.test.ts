import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import { getPositionBeats, seek } from "@/audio/positionBus";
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
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      metronomeOn: false,
    });
    seek(0);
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

    expect(getPositionBeats()).toBeCloseTo(20, 6);
  });

  it("does not jump when BPM changes during playback", () => {
    startTransportClock(clock);
    useTransportStore.getState().play();
    advanceFrame(1);
    const beforeChange = getPositionBeats();

    useProjectStore.getState().setBpm(140);

    expect(getPositionBeats()).toBe(beforeChange);
    advanceFrame(1);
    expect(getPositionBeats()).toBeCloseTo(
      beforeChange + 140 / 60,
      8,
    );
  });

  it("reanchors immediately when seeking during playback", () => {
    startTransportClock(clock);
    useTransportStore.getState().play();
    advanceFrame(1);

    seek(12);

    expect(getPositionBeats()).toBe(12);
    advanceFrame(0.5);
    expect(getPositionBeats()).toBeCloseTo(13, 8);
  });

  it("wraps at the loop boundary without accumulating frame error", () => {
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 4, endBeat: 8 },
    });
    startTransportClock(clock);
    seek(4);
    useTransportStore.getState().play();

    clock.advance(20.125);

    expect(getPositionBeats()).toBeCloseTo(4.25, 8);
  });

  it("pauses at the current position and resumes without jumping", () => {
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 4, endBeat: 8 },
    });
    startTransportClock(clock);
    seek(6);
    useTransportStore.getState().play();
    advanceFrame(0.25);

    useTransportStore.getState().pause();
    const pausedBeat = getPositionBeats();
    clock.advance(5);

    expect(pausedBeat).toBeCloseTo(6.5, 8);
    expect(getPositionBeats()).toBe(pausedBeat);

    useTransportStore.getState().play();
    clock.advance(0.25);
    expect(getPositionBeats()).toBeCloseTo(7, 8);
  });

  it("stops at the project start even when already paused", () => {
    startTransportClock(clock);
    seek(6);
    useTransportStore.getState().play();
    advanceFrame(0.25);
    useTransportStore.getState().pause();

    useTransportStore.getState().stop();

    expect(getPositionBeats()).toBe(0);
  });
});
