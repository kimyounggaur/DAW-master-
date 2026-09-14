import { afterEach, describe, expect, it } from "vitest";
import { DEVICE_KINDS, createDevice } from "@/audio/devices/registry";
import { createDrumSampler } from "@/audio/instruments/drumSampler";
import { createSimpleSynth } from "@/audio/instruments/simpleSynth";
import { scheduleMetronomeClick } from "@/audio/metronome";
import { collectFinished, panic } from "@/audio/voiceManager";
import {
  createFakeAudioContext,
  type FakeAudioContext,
} from "../helpers/fakeAudioContext";

function asOfflineContext(context: FakeAudioContext): BaseAudioContext {
  return Object.assign(context, {
    startRendering: async () => context.createBuffer(2, 1, context.sampleRate),
  }) as unknown as BaseAudioContext;
}

function nodeKinds(context: FakeAudioContext): string[] {
  return context.nodeCreations.slice(1).map((node) => node.kind);
}

describe("realtime/offline audio factory parity", () => {
  afterEach(() => {
    panic();
    collectFinished(1_000_000);
  });

  it("builds identical synth nodes and parameters for both context types", () => {
    const realtime = createFakeAudioContext();
    const offline = createFakeAudioContext();
    const realtimeSynth = createSimpleSynth(realtime.asAudioContext(), "track");
    const offlineSynth = createSimpleSynth(asOfflineContext(offline), "track");
    for (const synth of [realtimeSynth, offlineSynth]) {
      synth.setParam("waveform", 1);
      synth.setParam("cutoff", 800);
      synth.setParam("resonance", 2);
      synth.noteOn(64, 0.75, 1);
      synth.noteOff(64, 2);
    }

    expect(nodeKinds(offline)).toEqual(nodeKinds(realtime));
    expect(offline.oscillators[0]?.type).toBe("square");
    expect(offline.oscillators[0]?.type).toBe(realtime.oscillators[0]?.type);
    expect(offline.oscillators[0]?.frequency.value).toBe(
      realtime.oscillators[0]?.frequency.value,
    );
    expect(offline.gains.map((gain) => gain.gain.calls)).toEqual(
      realtime.gains.map((gain) => gain.gain.calls),
    );
    realtimeSynth.dispose();
    offlineSynth.dispose();
  });

  it("builds identical drum and metronome node graphs", () => {
    const realtime = createFakeAudioContext();
    const offline = createFakeAudioContext();
    const realtimeDrums = createDrumSampler(realtime.asAudioContext(), "track");
    const offlineDrums = createDrumSampler(asOfflineContext(offline), "track");
    realtimeDrums.trigger(0, 0.8, 1);
    offlineDrums.trigger(0, 0.8, 1);
    scheduleMetronomeClick(
      realtime.asAudioContext(),
      realtime.createGain(),
      2,
      true,
    );
    scheduleMetronomeClick(asOfflineContext(offline), offline.createGain(), 2, true);

    expect(nodeKinds(offline)).toEqual(nodeKinds(realtime));
    expect(offline.oscillators.map((node) => node.type)).toEqual(
      realtime.oscillators.map((node) => node.type),
    );
    expect(offline.oscillators.map((node) => node.frequency.value)).toEqual(
      realtime.oscillators.map((node) => node.frequency.value),
    );
    realtimeDrums.dispose();
    offlineDrums.dispose();
  });

  it("uses the same device factories, node counts and parameter values", () => {
    for (const kind of DEVICE_KINDS) {
      const realtime = createFakeAudioContext();
      const offline = createFakeAudioContext();
      const realtimeDevice = createDevice(kind, realtime.asAudioContext(), {
        bpm: 110,
        followProjectTempo: false,
      });
      const offlineDevice = createDevice(kind, asOfflineContext(offline), {
        bpm: 110,
        followProjectTempo: false,
      });
      if (!realtimeDevice || !offlineDevice) {
        throw new Error(`missing device factory: ${kind}`);
      }
      for (const param of realtimeDevice.params) {
        const value = param.min + (param.max - param.min) * 0.37;
        realtimeDevice.set(param.id, value);
        offlineDevice.set(param.id, value);
      }
      expect(nodeKinds(offline)).toEqual(nodeKinds(realtime));
      expect(
        offlineDevice.params.map((param) => offlineDevice.get(param.id)),
      ).toEqual(
        realtimeDevice.params.map((param) => realtimeDevice.get(param.id)),
      );
      realtimeDevice.dispose();
      offlineDevice.dispose();
    }
  });
});
