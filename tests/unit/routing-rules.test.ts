import { describe, expect, it } from "vitest";
import type { Send, Track, TrackType } from "@/model/track";
import {
  buildValidSendPlan,
  wouldCreateCycle,
} from "@/audio/tracks/routingRules";

function makeTrack(
  id: string,
  type: TrackType = "audio",
  sends: Send[] = [],
): Track {
  return {
    id,
    type,
    name: id,
    color: "",
    height: 64,
    mixer: {
      volumeDb: 0,
      pan: 0,
      muted: false,
      soloed: false,
      armed: false,
      sends,
    },
    devices: [],
    launcherSlots: [],
    timelineClips: [],
  };
}

function send(targetTrackId: string, amountDb = -6, preFader = false): Send {
  return { targetTrackId, amountDb, preFader };
}

describe("track send routing rules", () => {
  it("detects self, direct, and indirect feedback cycles", () => {
    const tracks = [
      makeTrack("a", "bus", [send("b")]),
      makeTrack("b", "bus", [send("c")]),
      makeTrack("c", "bus"),
    ];

    expect(wouldCreateCycle(tracks, "a", "a")).toBe(true);
    expect(wouldCreateCycle(tracks, "b", "a")).toBe(true);
    expect(wouldCreateCycle(tracks, "c", "a")).toBe(true);
    expect(wouldCreateCycle(tracks, "a", "c")).toBe(false);
  });

  it("terminates safely when an already-corrupt graph contains a cycle", () => {
    const tracks = [
      makeTrack("a", "bus", [send("b")]),
      makeTrack("b", "bus", [send("a")]),
      makeTrack("c", "bus"),
    ];

    expect(wouldCreateCycle(tracks, "c", "a")).toBe(false);
    expect(wouldCreateCycle(tracks, "a", "c")).toBe(false);
  });

  it("builds a deterministic acyclic plan from corrupt persisted sends", () => {
    const tracks = [
      makeTrack("source", "audio", [
        send("bus-a", -9, true),
        send("bus-a", -3),
        send("missing"),
      ]),
      makeTrack("bus-a", "bus", [send("bus-b", -12)]),
      makeTrack("bus-b", "bus", [
        send("source"),
        send("bus-b"),
        send("master", Number.NaN),
      ]),
      makeTrack("master", "master", [send("bus-a")]),
    ];

    expect(buildValidSendPlan(tracks)).toEqual([
      {
        sourceTrackId: "source",
        targetTrackId: "bus-a",
        amountDb: -9,
        preFader: true,
      },
      {
        sourceTrackId: "bus-a",
        targetTrackId: "bus-b",
        amountDb: -12,
        preFader: false,
      },
    ]);
  });

  it("does not mutate source tracks while planning", () => {
    const tracks = [
      makeTrack("source", "audio", [send("bus", -4)]),
      makeTrack("bus", "bus"),
    ];
    const before = structuredClone(tracks);

    buildValidSendPlan(tracks);

    expect(tracks).toEqual(before);
  });

  it("drops persisted sends whose destination is not a bus or master", () => {
    const tracks = [
      makeTrack("source", "audio", [send("ordinary")]),
      makeTrack("ordinary", "instrument"),
      makeTrack("master", "master"),
    ];

    expect(buildValidSendPlan(tracks)).toEqual([]);
  });
});
