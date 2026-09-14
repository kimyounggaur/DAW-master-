import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEVICE_REWIRE_FADE_SECONDS,
  disposeAllTrackDevices,
  syncTrackDevices,
} from "@/audio/devices/chain";
import { createCompressor } from "@/audio/devices/compressor";
import { createDelay } from "@/audio/devices/delay";
import { createEq3 } from "@/audio/devices/eq3";
import { createLimiter } from "@/audio/devices/limiter";
import { createReverb } from "@/audio/devices/reverb";
import { engine } from "@/audio/engine";
import {
  destroyTrackNode,
  getOrCreateTrackNode,
} from "@/audio/tracks/trackGraph";
import { useProjectStore } from "@/state/projectStore";
import {
  createFakeAudioContext,
  type FakeAudioContext,
  type FakeAudioNode,
  type FakeGainNode,
} from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

function nodeId(node: AudioNode): number {
  return (node as unknown as FakeAudioNode).id;
}

describe("incremental device chain", () => {
  const trackId = "audio-track";
  const deviceId = "device-1";
  let context: FakeAudioContext;

  beforeEach(() => {
    vi.useFakeTimers();
    context = createFakeAudioContext();
    engine.ctx = context.asAudioContext();
    engine.master = context.createGain();
    engine.bus = context.createGain();
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: trackId,
            type: "audio",
            devices: [{
              id: deviceId,
              kind: "compressor",
              bypass: false,
              params: {},
            }],
          },
        ],
      }),
      projectLoadRevision: 0,
    });
  });

  afterEach(() => {
    disposeAllTrackDevices();
    destroyTrackNode(trackId);
    destroyTrackNode("master");
    engine.ctx = null;
    engine.master = null;
    engine.bus = null;
    vi.useRealTimers();
  });

  it("inserts devices between the track input and pre-fader tap", () => {
    const trackNode = getOrCreateTrackNode(trackId);
    expect(trackNode).not.toBeNull();
    const gainCountBefore = context.gains.length;

    syncTrackDevices(trackId);

    const transition = context.gains[gainCountBefore] as FakeGainNode;
    const deviceInput = context.gains[gainCountBefore + 1] as FakeGainNode;
    const deviceOutput = context.gains[gainCountBefore + 2] as FakeGainNode;
    expect(context.connectionCalls).toContainEqual({
      fromId: nodeId(trackNode!.input),
      toId: deviceInput.id,
    });
    expect(context.connectionCalls).toContainEqual({
      fromId: deviceOutput.id,
      toId: transition.id,
    });
    expect(context.connectionCalls).toContainEqual({
      fromId: transition.id,
      toId: nodeId(trackNode!.preFaderTap),
    });
  });

  it("updates parameters and bypass without disconnecting the chain", () => {
    syncTrackDevices(trackId);
    const disconnectsBefore = context.disconnectCalls.length;

    useProjectStore.getState().setDeviceParam(trackId, deviceId, "makeup", 6);
    syncTrackDevices(trackId);
    useProjectStore.getState().setDeviceBypass(trackId, deviceId, true);
    syncTrackDevices(trackId);

    expect(context.disconnectCalls).toHaveLength(disconnectsBefore);
    const smoothedGainCalls = context.gains.flatMap((gain) => gain.gain.calls).filter(
      (call) => call.method === "setTargetAtTime" && call.timeConstant === 0.008,
    );
    expect(smoothedGainCalls.some((call) => call.value === 10 ** (6 / 20))).toBe(true);
    expect(smoothedGainCalls.some((call) => call.value === 0)).toBe(true);
    expect(smoothedGainCalls.some((call) => call.value === 1)).toBe(true);
  });

  it("fades around structural rewires and disposes removed devices", () => {
    syncTrackDevices(trackId);
    const compressor = context.nodeCreations.find(
      (node) => node.kind === "dynamicsCompressor",
    );
    expect(compressor).toBeDefined();
    const disconnectsBefore = context.disconnectCalls.length;

    useProjectStore.getState().removeDevice(trackId, deviceId);
    syncTrackDevices(trackId);

    expect(context.disconnectCalls).toHaveLength(disconnectsBefore);
    const transition = context.gains.find((gain) =>
      gain.gain.calls.some(
        (call) =>
          call.method === "linearRampToValueAtTime" &&
          call.value === 0 &&
          call.time === DEVICE_REWIRE_FADE_SECONDS,
      ),
    );
    expect(transition).toBeDefined();

    context.advance(DEVICE_REWIRE_FADE_SECONDS);
    vi.advanceTimersByTime(DEVICE_REWIRE_FADE_SECONDS * 1000);

    expect(context.disconnectCalls.length).toBeGreaterThan(disconnectsBefore);
    expect(context.disconnectCalls).toContainEqual({ nodeId: compressor!.id });
    expect(transition!.gain.calls).toContainEqual({
      method: "linearRampToValueAtTime",
      value: 1,
      time: DEVICE_REWIRE_FADE_SECONDS * 2,
    });
  });
});

describe("device smoothing", () => {
  it.each([
    ["eq3", createEq3],
    ["compressor", createCompressor],
    ["delay", createDelay],
    ["reverb", createReverb],
    ["limiter", createLimiter],
  ] as const)("smooths %s bypass crossfades over 8ms", (_kind, factory) => {
    const context = createFakeAudioContext();
    const device = factory(context.asAudioContext());
    const callsBefore = context.gains.reduce(
      (count, gain) => count + gain.gain.calls.length,
      0,
    );

    device.setBypass(true);

    const calls = context.gains.flatMap((gain) => gain.gain.calls).slice(callsBefore);
    expect(calls).toHaveLength(2);
    expect(calls).toEqual(expect.arrayContaining([
      expect.objectContaining({
        method: "setTargetAtTime",
        value: 1,
        time: 0,
        timeConstant: 0.008,
      }),
      expect.objectContaining({
        method: "setTargetAtTime",
        value: 0,
        time: 0,
        timeConstant: 0.008,
      }),
    ]));

    device.dispose();
  });
});
