import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearAudioPlayback } from "@/audio/clipScheduler";
import { createManualClock, type ManualAudioClock } from "@/audio/clock";
import { engine } from "@/audio/engine";
import { installMetronome } from "@/audio/metronome";
import {
  clearProducers,
  resyncSchedule,
  startScheduler,
  stopScheduler,
} from "@/audio/scheduler";
import { reanchor } from "@/audio/timeline";
import { activeVoiceCount } from "@/audio/voiceManager";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { createFakeAudioContext, type FakeAudioContext } from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

describe("metronome scheduling lifecycle", () => {
  let context: FakeAudioContext;
  let clock: ManualAudioClock;
  let removeMetronome: (() => void) | null;

  beforeEach(() => {
    stopScheduler();
    clearProducers();
    clearAudioPlayback();
    removeMetronome = null;
    context = createFakeAudioContext();
    clock = createManualClock();
    engine.ctx = context.asAudioContext();
    engine.bus = context.createGain();
    engine.master = context.createGain();
    useProjectStore.setState({ project: makeProject({ bpm: 120 }) });
    useTransportStore.setState({
      isPlaying: true,
      isRecording: false,
      loop: { enabled: false, startBeat: 0, endBeat: 4 },
      metronomeOn: true,
    });
    reanchor(0, 0, 120);
    removeMetronome = installMetronome();
  });

  afterEach(() => {
    removeMetronome?.();
    stopScheduler();
    clearProducers();
    clearAudioPlayback();
    engine.ctx = null;
    engine.bus = null;
    engine.master = null;
  });

  it("registers each click as a managed oscillator/gain voice", () => {
    const voicesBefore = activeVoiceCount();

    resyncSchedule(clock);

    expect(context.oscillators).toHaveLength(1);
    expect(activeVoiceCount()).toBe(voicesBefore + 1);
    clearAudioPlayback();
    expect(context.oscillators[0]?.stopCalls.at(-1)?.when).toBeCloseTo(0.012, 8);
  });

  it("re-triggers beat zero through eight one-beat loop occurrences", () => {
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 0, endBeat: 1 },
    });
    startScheduler(clock);
    resyncSchedule(clock);

    for (let tick = 0; tick < 142; tick += 1) {
      context.advance(0.025);
      clock.advance(0.025);
    }

    expect(context.oscillators).toHaveLength(8);
  });
});
