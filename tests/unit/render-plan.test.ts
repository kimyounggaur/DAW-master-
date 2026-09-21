import { describe, expect, it } from "vitest";
import type { Project } from "@/model/project";
import {
  estimateAutomaticTailSeconds,
  resolveBounceRange,
  resolveRenderPlan,
  resolveTailSeconds,
} from "@/audio/render/renderPlan";

function projectFixture(): Project {
  return {
    id: "project",
    version: 3,
    meta: {
      title: "Test",
      bpm: 120,
      timeSig: [4, 4],
      key: { tonic: "C", scale: "major" },
      createdAt: 0,
      updatedAt: 0,
    },
    tracks: [
      {
        id: "track",
        type: "instrument",
        name: "Synth",
        color: "#fff",
        height: 64,
        mixer: { volumeDb: 0, pan: 0, muted: false, soloed: false, armed: false, sends: [] },
        devices: [{ id: "verb", kind: "reverb", bypass: false, params: { size: 2.5 } }],
        instrument: { id: "synth", kind: "simple-synth", bypass: false, params: { release: 0.75 } },
        launcherSlots: [],
        timelineClips: ["a", "b"],
      },
    ],
    clips: {
      a: {
        id: "a",
        trackId: "track",
        type: "midi",
        name: "A",
        startBeat: 2,
        lengthBeats: 4,
        loop: false,
        notes: [],
      },
      b: {
        id: "b",
        trackId: "track",
        type: "midi",
        name: "B",
        startBeat: 10,
        lengthBeats: 2,
        loop: false,
        notes: [],
      },
    },
    scenes: [],
    arrangement: { lengthBars: 8 },
    markers: [],
    automation: [],
  };
}

describe("render plan", () => {
  it("resolves whole, loop and selected clip ranges", () => {
    const project = projectFixture();
    expect(resolveBounceRange(project, { mode: "whole" })).toEqual({ startBeat: 0, endBeat: 32 });
    expect(
      resolveBounceRange(project, { mode: "loop", loop: { startBeat: 4, endBeat: 12 } }),
    ).toEqual({ startBeat: 4, endBeat: 12 });
    expect(resolveBounceRange(project, { mode: "selection", selectedClipIds: ["a", "b"] })).toEqual(
      { startBeat: 2, endBeat: 12 },
    );
  });

  it("falls back to the whole arrangement for an invalid range", () => {
    const project = projectFixture();
    expect(resolveBounceRange(project, { mode: "selection", selectedClipIds: [] })).toEqual({
      startBeat: 0,
      endBeat: 32,
    });
    expect(
      resolveBounceRange(project, { mode: "loop", loop: { startBeat: 8, endBeat: 4 } }),
    ).toEqual({ startBeat: 0, endBeat: 32 });
  });

  it("combines the longest reverb and release and caps user tail at ten seconds", () => {
    const project = projectFixture();
    expect(estimateAutomaticTailSeconds(project)).toBe(3.25);
    expect(resolveTailSeconds(project, 1)).toBe(3.25);
    expect(resolveTailSeconds(project, 12)).toBe(10);
  });

  it("builds a duration from the chosen range plus the larger tail", () => {
    const project = projectFixture();
    expect(
      resolveRenderPlan(project, {
        range: { mode: "selection", selectedClipIds: ["a", "b"] },
        tailSeconds: 5,
      }),
    ).toEqual({
      startBeat: 2,
      endBeat: 12,
      tailSeconds: 5,
      durationSeconds: 10,
    });
  });

  it("keeps complete selected clips even when they extend beyond arrangement", () => {
    const project = projectFixture();
    project.clips.b!.startBeat = 30;
    project.clips.b!.lengthBeats = 6;

    expect(
      resolveBounceRange(project, {
        mode: "selection",
        selectedClipIds: ["b"],
      }),
    ).toEqual({ startBeat: 30, endBeat: 36 });
  });

  it("sanitizes corrupt tail params and rejects an invalid BPM", () => {
    const project = projectFixture();
    project.tracks[0]!.devices[0]!.params.size = Number.NaN;
    project.tracks[0]!.instrument!.params.release = Number.POSITIVE_INFINITY;

    expect(estimateAutomaticTailSeconds(project)).toBe(1.3);
    expect(resolveTailSeconds(project, Number.NaN)).toBe(1.3);
    project.meta.bpm = 0;
    expect(() => resolveRenderPlan(project)).toThrow(/BPM/);
  });
});
