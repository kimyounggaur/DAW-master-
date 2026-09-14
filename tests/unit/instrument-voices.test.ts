import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engine } from "@/audio/engine";
import { createDrumSampler, type DrumSampler } from "@/audio/instruments/drumSampler";
import {
  disposeInstrument,
  getInstrument,
  getOrCreateInstrument,
} from "@/audio/instruments/hosting";
import { createSimpleSynth, type SimpleSynth } from "@/audio/instruments/simpleSynth";
import { destroyTrackNode } from "@/audio/tracks/trackGraph";
import {
  activeVoiceCount,
  collectFinished,
  panic,
  panicTrack,
} from "@/audio/voiceManager";
import { useProjectStore } from "@/state/projectStore";
import {
  FakeGainNode,
  type FakeAudioContext,
  type FakeOscillatorNode,
  createFakeAudioContext,
} from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

function captureGainNodes(context: FakeAudioContext): FakeGainNode[] {
  const gains: FakeGainNode[] = [];
  const createGain = context.createGain.bind(context);
  context.createGain = () => {
    const gain = createGain();
    gains.push(gain as unknown as FakeGainNode);
    return gain;
  };
  return gains;
}

function finishOscillator(fakeOscillator: FakeOscillatorNode): void {
  const oscillator = fakeOscillator.asOscillatorNode();
  oscillator.onended?.call(oscillator, {} as Event);
}

describe("instrument voice lifecycle", () => {
  let context: FakeAudioContext;
  let disposables: Array<SimpleSynth | DrumSampler>;

  beforeEach(() => {
    panic();
    collectFinished(1_000_000);
    context = createFakeAudioContext();
    engine.ctx = context.asAudioContext();
    engine.bus = context.createGain();
    engine.master = context.createGain();
    disposables = [];
  });

  afterEach(() => {
    for (const instrument of disposables) instrument.dispose();
    disposeInstrument("host-track");
    panic();
    collectFinished(1_000_000);
    destroyTrackNode("host-track");
    engine.ctx = null;
    engine.bus = null;
    engine.master = null;
  });

  it("shapes synth velocity and releases only the oldest held matching pitch", () => {
    const gains = captureGainNodes(context);
    const synth = createSimpleSynth(context.asAudioContext(), "synth-track");
    disposables.push(synth);

    synth.noteOn(60, 0.5, 0);
    synth.noteOn(60, 1, 1);
    const firstAmp = gains[1];
    const secondAmp = gains[2];
    const firstOscillator = context.oscillators[0];
    const secondOscillator = context.oscillators[1];
    if (!firstAmp || !secondAmp || !firstOscillator || !secondOscillator) {
      throw new Error("synth fixture did not create two voices");
    }

    expect(firstAmp.gain.calls[1]).toEqual({
      method: "linearRampToValueAtTime",
      value: Math.pow(0.5, 1.5),
      time: 0.01,
    });

    synth.noteOff(60, 2);

    expect(firstAmp.gain.calls.slice(-2)).toEqual([
      { method: "cancelAndHoldAtTime", time: 2 },
      { method: "linearRampToValueAtTime", value: 0, time: 2.3 },
    ]);
    expect(firstOscillator.stopCalls[0]?.when).toBeCloseTo(2.3, 10);
    expect(secondOscillator.stopCalls).toHaveLength(0);

    synth.noteOff(60, 3);
    expect(secondAmp.gain.calls.slice(-2)).toEqual([
      { method: "cancelAndHoldAtTime", time: 3 },
      { method: "linearRampToValueAtTime", value: 0, time: 3.3 },
    ]);
    expect(secondOscillator.stopCalls[0]?.when).toBeCloseTo(3.3, 10);
  });

  it("steals the oldest synth voice with an 8ms fade", () => {
    const gains = captureGainNodes(context);
    const synth = createSimpleSynth(context.asAudioContext(), "synth-track");
    disposables.push(synth);

    for (let voice = 0; voice < 17; voice += 1) {
      synth.noteOn(60 + voice, 1, voice / 10);
    }
    const oldest = context.oscillators[0];
    const next = context.oscillators[1];
    const oldestAmp = gains[1];
    if (!oldest || !next || !oldestAmp) {
      throw new Error("voice-steal fixture is incomplete");
    }

    expect(oldest.stopCalls.at(-1)?.when).toBeCloseTo(0.008, 10);
    expect(oldestAmp.gain.calls.slice(-2)).toEqual([
      { method: "cancelAndHoldAtTime", time: 0 },
      { method: "linearRampToValueAtTime", value: 0, time: 0.008 },
    ]);
    expect(next.stopCalls).toHaveLength(0);

    synth.noteOff(60, 2);
    expect(oldest.stopCalls).toHaveLength(1);
    finishOscillator(oldest);
    expect(activeVoiceCount()).toBe(16);
  });

  it("rolls back a synth voice when oscillator start scheduling fails", () => {
    const gains = captureGainNodes(context);
    const createOscillator = context.createOscillator.bind(context);
    context.createOscillator = () => {
      const oscillator = createOscillator();
      vi.spyOn(oscillator, "start").mockImplementation(() => {
        throw new DOMException("cannot start", "InvalidStateError");
      });
      vi.spyOn(oscillator, "stop").mockImplementation(() => {
        throw new DOMException("never started", "InvalidStateError");
      });
      return oscillator;
    };
    const synth = createSimpleSynth(context.asAudioContext(), "synth-track");
    disposables.push(synth);

    expect(() => synth.noteOn(60, 1, 1)).toThrow("cannot start");

    const oscillator = context.oscillators[0];
    const amp = gains[1];
    if (!oscillator || !amp) throw new Error("failed synth voice was not created");
    expect(activeVoiceCount()).toBe(0);
    expect(oscillator.disconnectCount).toBe(1);
    expect(amp.disconnectCount).toBe(1);

    synth.noteOff(60, 2);
    expect(oscillator.stopCalls).toHaveLength(0);
  });

  it("registers a loaded drum source with a dedicated smoothed gain", () => {
    const gains = captureGainNodes(context);
    const sampler = createDrumSampler(context.asAudioContext(), "drum-track");
    disposables.push(sampler);
    const buffer = context.createBuffer(1, 4_800, context.sampleRate);
    const firstVoice = sampler.voices[0];
    if (!firstVoice) throw new Error("drum fixture has no first voice");
    firstVoice.buffer = buffer;
    context.advance(1);

    sampler.trigger(0, 0.5, 1);

    const source = context.bufferSources[0];
    const voiceGain = gains[1];
    if (!source || !voiceGain) throw new Error("loaded drum voice was not created");
    expect(source.startCalls).toEqual([{ when: 1 }]);
    expect(voiceGain.gain.calls.slice(0, 2)).toEqual([
      { method: "setValueAtTime", value: 0, time: 1 },
      { method: "linearRampToValueAtTime", value: 0.5, time: 1.005 },
    ]);
    expect(panicTrack("other-track")).toBe(0);
    expect(panicTrack("drum-track")).toBe(1);
    expect(source.stopCalls[0]?.when).toBeCloseTo(1.012, 10);

    source.finish();
    expect(activeVoiceCount()).toBe(0);
  });

  it("rolls back a loaded drum voice when source start scheduling fails", () => {
    const gains = captureGainNodes(context);
    const createBufferSource = context.createBufferSource.bind(context);
    context.createBufferSource = () => {
      const source = createBufferSource();
      vi.spyOn(source, "start").mockImplementation(() => {
        throw new DOMException("cannot start", "InvalidStateError");
      });
      vi.spyOn(source, "stop").mockImplementation(() => {
        throw new DOMException("never started", "InvalidStateError");
      });
      return source;
    };
    const sampler = createDrumSampler(context.asAudioContext(), "drum-track");
    disposables.push(sampler);
    const firstVoice = sampler.voices[0];
    if (!firstVoice) throw new Error("drum fixture has no first voice");
    firstVoice.buffer = context.createBuffer(1, 4_800, context.sampleRate);

    expect(() => sampler.trigger(0, 1, 1)).toThrow("cannot start");

    const source = context.bufferSources[0];
    const voiceGain = gains[1];
    if (!source || !voiceGain) throw new Error("failed drum voice was not created");
    expect(activeVoiceCount()).toBe(0);
    expect(source.disconnectCount).toBe(1);
    expect(voiceGain.disconnectCount).toBe(1);
  });

  it("aborts a fallback drum voice when stop scheduling fails", () => {
    const gains = captureGainNodes(context);
    const createOscillator = context.createOscillator.bind(context);
    context.createOscillator = () => {
      const oscillator = createOscillator();
      vi.spyOn(oscillator, "stop").mockImplementation(() => {
        throw new DOMException("cannot stop", "InvalidStateError");
      });
      return oscillator;
    };
    const sampler = createDrumSampler(context.asAudioContext(), "drum-track");
    disposables.push(sampler);

    expect(() => sampler.trigger(0, 1, 0)).toThrow("cannot stop");

    const oscillator = context.oscillators[0];
    const voiceGain = gains[1];
    if (!oscillator || !voiceGain) throw new Error("failed fallback voice was not created");
    expect(activeVoiceCount()).toBe(0);
    expect(oscillator.disconnectCount).toBe(1);
    expect(voiceGain.disconnectCount).toBe(1);
  });

  it("registers oscillator and noise fallback drums and disposes them smoothly", () => {
    const gains = captureGainNodes(context);
    const sampler = createDrumSampler(context.asAudioContext(), "drum-track");
    disposables.push(sampler);

    sampler.trigger(0, 1, 0);
    sampler.trigger(1, 0.75, 0);
    const oscillator = context.oscillators[0];
    const noise = context.bufferSources[0];
    const output = gains[0];
    if (!oscillator || !noise || !output) {
      throw new Error("fallback drum fixture is incomplete");
    }
    expect(activeVoiceCount()).toBe(2);

    sampler.dispose();
    sampler.dispose();
    expect(oscillator.stopCalls.at(-1)?.when).toBeCloseTo(0.012, 10);
    expect(noise.stopCalls.at(-1)?.when).toBeCloseTo(0.012, 10);
    expect(output.disconnectCount).toBe(0);

    finishOscillator(oscillator);
    noise.finish();
    expect(activeVoiceCount()).toBe(0);
    expect(output.disconnectCount).toBe(1);
  });

  it("passes the track owner through hosting and uses the dispose contract", () => {
    useProjectStore.setState({
      project: makeProject({
        includeMaster: false,
        tracks: [{ id: "host-track", type: "instrument" }],
      }),
    });
    const instrument = getOrCreateInstrument("host-track");
    if (!instrument || instrument.kind !== "simpleSynth") {
      throw new Error("hosted synth was not created");
    }
    instrument.impl.noteOn(64, 1, 0);
    const oscillator = context.oscillators[0];
    if (!oscillator) throw new Error("hosted synth voice was not created");
    const output = instrument.impl.output as unknown as FakeGainNode;

    expect(panicTrack("other-track")).toBe(0);
    expect(panicTrack("host-track")).toBe(1);
    disposeInstrument("host-track");

    expect(getInstrument("host-track")).toBeNull();
    expect(oscillator.stopCalls.at(-1)?.when).toBeCloseTo(0.012, 10);
    finishOscillator(oscillator);
    expect(output.disconnectCount).toBe(1);
  });
});
