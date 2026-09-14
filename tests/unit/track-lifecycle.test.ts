import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engine } from "@/audio/engine";
import {
  destroyTrackNode,
  getOrCreateTrackNode,
  getTrackNode,
} from "@/audio/tracks/trackGraph";
import { subscribeTrackLifecycle } from "@/audio/tracks/lifecycle";
import { useProjectStore } from "@/state/projectStore";
import { createFakeAudioContext, type FakeAudioContext } from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

describe("track audio-node lifecycle", () => {
  const trackId = "audio-track";
  let context: FakeAudioContext;
  let stopLifecycle: () => void;

  beforeEach(() => {
    context = createFakeAudioContext();
    engine.ctx = context.asAudioContext();
    engine.bus = context.createGain();
    engine.master = context.createGain();
    useProjectStore.setState({
      project: makeProject({
        tracks: [{ id: trackId, type: "audio", clips: [{ type: "audio" }] }],
      }),
      projectLoadRevision: 0,
    });
    stopLifecycle = subscribeTrackLifecycle();
  });

  afterEach(() => {
    stopLifecycle();
    destroyTrackNode(trackId);
    engine.ctx = null;
    engine.bus = null;
    engine.master = null;
  });

  it("disconnects every node when destroyTrackNode is called", () => {
    const node = getOrCreateTrackNode(trackId);
    expect(node).not.toBeNull();

    destroyTrackNode(trackId);

    expect(getTrackNode(trackId)).toBeNull();
    expect(context.disconnectCalls).toHaveLength(5);
  });

  it("removing a track destroys its audio graph", () => {
    const node = getOrCreateTrackNode(trackId);
    expect(node).not.toBeNull();

    useProjectStore.getState().removeTrack(trackId);

    expect(getTrackNode(trackId)).toBeNull();
    expect(context.disconnectCalls).toHaveLength(5);
  });
});
