import { describe, expect, it } from "vitest";
import type { Send, Track, TrackType } from "@/model/track";
import { computeEffectiveMute } from "@/audio/tracks/soloState";

interface TrackOptions {
  readonly muted?: boolean;
  readonly soloed?: boolean;
  readonly sends?: Send[];
}

function makeTrack(
  id: string,
  type: TrackType,
  options: TrackOptions = {},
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
      muted: options.muted ?? false,
      soloed: options.soloed ?? false,
      armed: false,
      sends: options.sends ?? [],
    },
    devices: [],
    launcherSlots: [],
    timelineClips: [],
  };
}

function send(targetTrackId: string): Send {
  return { targetTrackId, amountDb: -6, preFader: false };
}

describe("effective track solo state", () => {
  it("honors explicit mute when no eligible source track is soloed", () => {
    const result = computeEffectiveMute([
      makeTrack("audio-a", "audio"),
      makeTrack("audio-b", "audio", { muted: true }),
      makeTrack("bus", "bus", { soloed: true }),
      makeTrack("master", "master", { soloed: true }),
    ]);

    expect(Object.fromEntries(result)).toEqual({
      "audio-a": false,
      "audio-b": true,
      bus: false,
      master: false,
    });
  });

  it("mutes siblings while recursively preserving buses fed by a soloed source", () => {
    const result = computeEffectiveMute([
      makeTrack("solo", "audio", {
        soloed: true,
        sends: [send("bus-a")],
      }),
      makeTrack("sibling", "instrument"),
      makeTrack("bus-a", "bus", { sends: [send("bus-b")] }),
      makeTrack("bus-b", "bus"),
      makeTrack("unrelated-bus", "bus"),
      makeTrack("master", "master"),
    ]);

    expect(Object.fromEntries(result)).toEqual({
      solo: false,
      sibling: true,
      "bus-a": false,
      "bus-b": false,
      "unrelated-bus": true,
      master: false,
    });
  });

  it("lets explicit mute win over solo propagation", () => {
    const result = computeEffectiveMute([
      makeTrack("solo", "audio", {
        soloed: true,
        muted: true,
        sends: [send("bus")],
      }),
      makeTrack("bus", "bus", { muted: true }),
      makeTrack("master", "master", { muted: true }),
    ]);

    expect(Object.fromEntries(result)).toEqual({
      solo: true,
      bus: true,
      master: true,
    });
  });

  it("does not open an ordinary destination track through a malformed send", () => {
    const result = computeEffectiveMute([
      makeTrack("solo", "audio", {
        soloed: true,
        sends: [send("ordinary-target")],
      }),
      makeTrack("ordinary-target", "audio"),
      makeTrack("master", "master"),
    ]);

    expect(result.get("solo")).toBe(false);
    expect(result.get("ordinary-target")).toBe(true);
    expect(result.get("master")).toBe(false);
  });
});
