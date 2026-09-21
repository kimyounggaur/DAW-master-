import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engine, dbToLinear } from "@/audio/engine";
import {
  destroyAllTrackNodes,
  destroyTrackNode,
  getSendGainNode,
  getSendGateNode,
  getTrackNode,
  syncAll,
} from "@/audio/tracks/trackGraph";
import { useProjectStore } from "@/state/projectStore";
import {
  createFakeAudioContext,
  type FakeAudioContext,
  type FakeAudioNode,
  type FakeGainNode,
} from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";
import { resolveRealtimeAutomationTarget } from "@/audio/automation/targets";

function id(node: AudioNode): number {
  return (node as unknown as FakeAudioNode).id;
}

function hasConnection(context: FakeAudioContext, source: AudioNode, target: AudioNode): boolean {
  return context.connectionCalls.some(
    (call) => call.fromId === id(source) && call.toId === id(target),
  );
}

function fakeGain(node: GainNode): FakeGainNode {
  return node as unknown as FakeGainNode;
}

describe("realtime track graph", () => {
  let context: FakeAudioContext;

  beforeEach(() => {
    context = createFakeAudioContext();
    engine.ctx = context.asAudioContext();
    engine.bus = context.createGain();
    engine.master = context.createGain();
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "source-a",
            type: "audio",
            mixer: {
              sends: [{ targetTrackId: "reverb", amountDb: -6, preFader: true }],
            },
          },
          {
            id: "source-b",
            type: "instrument",
            mixer: {
              sends: [{ targetTrackId: "reverb", amountDb: -9, preFader: false }],
            },
          },
          { id: "reverb", type: "bus" },
          {
            id: "master",
            type: "master",
            mixer: { volumeDb: -20 },
          },
        ],
        includeMaster: false,
      }),
      projectLoadRevision: 0,
    });
  });

  afterEach(() => {
    destroyAllTrackNodes();
    engine.setSoftClipperBypass(false);
    engine.ctx = null;
    engine.bus = null;
    engine.master = null;
  });

  it("routes inserts before the fader and every strip through the real master", () => {
    syncAll();
    const source = getTrackNode("source-a");
    const bus = getTrackNode("reverb");
    const master = getTrackNode("master");
    expect(source && bus && master).toBeTruthy();
    if (!source || !bus || !master || !engine.master || !engine.bus) return;

    expect(hasConnection(context, source.input, source.preFaderTap)).toBe(true);
    expect(hasConnection(context, source.preFaderTap, source.gain)).toBe(true);
    expect(hasConnection(context, source.gain, source.pan)).toBe(true);
    expect(hasConnection(context, source.pan, source.postFaderTap)).toBe(true);
    expect(hasConnection(context, source.postFaderTap, source.output)).toBe(true);
    expect(hasConnection(context, source.output, master.input)).toBe(true);
    expect(hasConnection(context, bus.output, master.input)).toBe(true);
    expect(hasConnection(context, master.output, engine.master)).toBe(true);
    expect(hasConnection(context, engine.bus, master.input)).toBe(true);

    const masterFader = fakeGain(master.gain).gain;
    expect(masterFader.calls.at(-1)).toMatchObject({
      method: "setTargetAtTime",
      value: dbToLinear(-20),
      timeConstant: 0.01,
    });
  });

  it("creates independent smoothed pre/post sends into the same bus", () => {
    syncAll();
    const sourceA = getTrackNode("source-a");
    const sourceB = getTrackNode("source-b");
    const target = getTrackNode("reverb");
    const sendA = getSendGainNode("source-a", "reverb");
    const sendB = getSendGainNode("source-b", "reverb");
    const sendGateA = getSendGateNode("source-a", "reverb");
    const sendGateB = getSendGateNode("source-b", "reverb");
    expect(sourceA && sourceB && target && sendA && sendB).toBeTruthy();
    if (!sourceA || !sourceB || !target || !sendA || !sendB) return;

    expect(hasConnection(context, sourceA.preFaderTap, sendA)).toBe(true);
    expect(hasConnection(context, sourceB.postFaderTap, sendB)).toBe(true);
    expect(sendGateA && hasConnection(context, sendA, sendGateA)).toBe(true);
    expect(sendGateA && hasConnection(context, sendGateA, target.input)).toBe(true);
    expect(sendGateB && hasConnection(context, sendB, sendGateB)).toBe(true);
    expect(sendGateB && hasConnection(context, sendGateB, target.input)).toBe(true);
    expect(fakeGain(sendA).gain.calls.at(-1)).toMatchObject({
      method: "setTargetAtTime",
      value: dbToLinear(-6),
      timeConstant: 0.01,
    });
    expect(fakeGain(sendB).gain.calls.at(-1)).toMatchObject({
      method: "setTargetAtTime",
      value: dbToLinear(-9),
      timeConstant: 0.01,
    });
  });

  it("keeps volume separate from the mute/solo gate and prevents send leakage", () => {
    const project = makeProject({
      tracks: [
        {
          id: "solo",
          type: "audio",
          mixer: {
            soloed: true,
            volumeDb: -12,
            sends: [{ targetTrackId: "bus", amountDb: -3, preFader: true }],
          },
        },
        {
          id: "sibling",
          type: "audio",
          mixer: {
            volumeDb: -18,
            sends: [{ targetTrackId: "bus", amountDb: -3, preFader: true }],
          },
        },
        { id: "bus", type: "bus" },
        { id: "master", type: "master" },
      ],
      includeMaster: false,
    });
    useProjectStore.setState({ project, projectLoadRevision: 0 });

    syncAll();
    const solo = getTrackNode("solo");
    const sibling = getTrackNode("sibling");
    const siblingSend = getSendGainNode("sibling", "bus");
    const siblingSendGate = getSendGateNode("sibling", "bus");
    expect(solo && sibling && siblingSend).toBeTruthy();
    if (!solo || !sibling || !siblingSend) return;

    expect(fakeGain(solo.gain).gain.calls.at(-1)?.value).toBeCloseTo(dbToLinear(-12));
    expect(fakeGain(solo.output).gain.calls.at(-1)?.value).toBe(1);
    expect(fakeGain(sibling.gain).gain.calls.at(-1)?.value).toBeCloseTo(dbToLinear(-18));
    expect(fakeGain(sibling.output).gain.calls.at(-1)?.value).toBe(0);
    expect(fakeGain(siblingSend).gain.calls.at(-1)?.value).toBeCloseTo(dbToLinear(-3));
    expect(siblingSendGate && fakeGain(siblingSendGate).gain.calls.at(-1)?.value).toBe(0);
    const volumeBinding = resolveRealtimeAutomationTarget(
      { kind: "trackVolume", trackId: "sibling" },
      project,
    );
    const sendBinding = resolveRealtimeAutomationTarget(
      { kind: "trackSend", trackId: "sibling", sendIndex: 0 },
      project,
    );
    expect(volumeBinding?.param).toBe(sibling.gain.gain);
    expect(volumeBinding?.mapValue(-18)).toBeCloseTo(dbToLinear(-18));
    expect(sendBinding?.param).toBe(siblingSend.gain);
    expect(sendBinding?.param).not.toBe(siblingSendGate?.gain);
  });

  it("treats an empty automation lane as inactive and keeps the mixer base value", () => {
    const project = structuredClone(useProjectStore.getState().project);
    const source = project.tracks.find((track) => track.id === "source-a");
    if (!source) throw new Error("source track missing from fixture");
    source.mixer.volumeDb = -15;
    project.automation = [
      {
        id: "empty-volume-lane",
        target: { kind: "trackVolume", trackId: source.id },
        points: [],
      },
    ];
    useProjectStore.setState({ project });

    syncAll();

    const node = getTrackNode(source.id);
    expect(node).not.toBeNull();
    expect(node && fakeGain(node.gain).gain.calls.at(-1)).toMatchObject({
      method: "setTargetAtTime",
      value: dbToLinear(-15),
      timeConstant: 0.01,
    });
  });

  it("removes all send nodes that source from or target a destroyed track", () => {
    syncAll();
    expect(getSendGainNode("source-a", "reverb")).not.toBeNull();
    expect(getSendGainNode("source-b", "reverb")).not.toBeNull();

    destroyTrackNode("reverb");

    expect(getSendGainNode("source-a", "reverb")).toBeNull();
    expect(getSendGainNode("source-b", "reverb")).toBeNull();
    expect(getTrackNode("reverb")).toBeNull();
  });

  it("propagates the persisted master soft-clipper bypass", () => {
    const project = structuredClone(useProjectStore.getState().project);
    const master = project.tracks.find((track) => track.type === "master");
    if (!master) throw new Error("master missing from fixture");
    master.mixer.softClipperBypass = true;
    useProjectStore.setState({ project });

    syncAll();

    expect(engine.isSoftClipperBypassed).toBe(true);
  });
});
