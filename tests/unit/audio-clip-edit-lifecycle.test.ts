import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  subscribeAudioClipEditLifecycle,
  type AudioClipEditDependencies,
} from "@/audio/clipEditLifecycle";
import {
  createScheduleDedupe,
  type ScheduleIdentity,
} from "@/audio/scheduleDedupe";
import { createVoiceManager } from "@/audio/voiceManager";
import { useProjectStore } from "@/state/projectStore";
import {
  createFakeAudioContext,
  type FakeAudioBufferSourceNode,
  type FakeAudioContext,
} from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

function identity(clipId: string): ScheduleIdentity {
  return {
    generation: 1,
    source: "timeline",
    owner: `${clipId}:${clipId}`,
    event: "audio",
    track: "audio-track",
    clipId,
  };
}

describe("live audio clip edit lifecycle", () => {
  let context: FakeAudioContext;
  let stopLifecycle: (() => void) | null = null;

  beforeEach(() => {
    stopLifecycle?.();
    stopLifecycle = null;
    context = createFakeAudioContext();
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "audio-track",
            type: "audio",
            clips: [
              { id: "clip-a", type: "audio", lengthBeats: 8 },
              { id: "clip-b", type: "audio", startBeat: 8, lengthBeats: 8 },
            ],
          },
        ],
      }),
      projectLoadRevision: 0,
    });
  });

  afterEach(() => {
    stopLifecycle?.();
    stopLifecycle = null;
  });

  function installFixture(): {
    readonly clipASource: FakeAudioBufferSourceNode;
    readonly clipBSource: FakeAudioBufferSourceNode;
    readonly hasReservation: (clipId: string) => boolean;
    readonly resync: ReturnType<typeof vi.fn>;
    readonly sequence: string[];
  } {
    const manager = createVoiceManager();
    const dedupe = createScheduleDedupe({ getGeneration: () => 1 });
    const sequence: string[] = [];
    const resync = vi.fn((ctxTime: number) => {
      sequence.push(`resync:${ctxTime}`);
    });

    const register = (clipId: string): FakeAudioBufferSourceNode => {
      const source = context.createBufferSource();
      const fakeSource = context.bufferSources.at(-1);
      if (!fakeSource) throw new Error("fake source was not created");
      const gain = context.createGain();
      source.connect(gain);
      manager.register({
        source,
        gain,
        owner: { kind: "audio-clip", trackId: "audio-track", clipId },
        startsAt: 0,
        endsAt: 10,
      });
      const token = dedupe.reserve(identity(clipId), 0, { retainUntil: 10 });
      if (!token) throw new Error("dedupe fixture reservation failed");
      return fakeSource;
    };

    const dependencies: AudioClipEditDependencies = {
      clearScheduledClip: (clipId) => {
        sequence.push(`clear:${clipId}`);
        return dedupe.clearClip(clipId);
      },
      panicClip: (clipId) => {
        sequence.push(`panic:${clipId}`);
        return manager.panicClip(clipId);
      },
      resync,
      now: () => context.currentTime,
    };
    const clipASource = register("clip-a");
    const clipBSource = register("clip-b");
    stopLifecycle = subscribeAudioClipEditLifecycle(dependencies);

    return {
      clipASource,
      clipBSource,
      hasReservation: (clipId) => dedupe.has(identity(clipId)),
      resync,
      sequence,
    };
  }

  it.each(["resize", "pitch"] as const)(
    "%s invalidates only the edited clip, fades its voice, and resyncs",
    (edit) => {
      const fixture = installFixture();
      context.advance(1);

      if (edit === "resize") {
        useProjectStore.getState().resizeClip("clip-a", 2);
      } else {
        useProjectStore.getState().updateClip("clip-a", {
          pitchSemitones: 12,
        });
      }

      expect(fixture.hasReservation("clip-a")).toBe(false);
      expect(fixture.hasReservation("clip-b")).toBe(true);
      expect(fixture.clipASource.stopCalls[0]?.when).toBeCloseTo(1.012, 10);
      expect(fixture.clipBSource.stopCalls).toHaveLength(0);
      expect(fixture.resync).toHaveBeenCalledOnce();
      expect(fixture.resync).toHaveBeenCalledWith(1);
      expect(fixture.sequence).toEqual([
        "clear:clip-a",
        "panic:clip-a",
        "resync:1",
      ]);
    },
  );

  it("does not disturb audio for display-only or unrelated project edits", () => {
    const fixture = installFixture();

    useProjectStore.getState().updateClip("clip-a", { name: "Renamed" });
    useProjectStore.getState().setTitle("Another title");

    expect(fixture.hasReservation("clip-a")).toBe(true);
    expect(fixture.hasReservation("clip-b")).toBe(true);
    expect(fixture.clipASource.stopCalls).toHaveLength(0);
    expect(fixture.clipBSource.stopCalls).toHaveLength(0);
    expect(fixture.resync).not.toHaveBeenCalled();
    expect(fixture.sequence).toEqual([]);
  });
});
