import { describe, expect, it } from "vitest";
import {
  findClipsInMarquee,
  isClipTrackCompatible,
  mapClipPlacements,
  resolveMoveSnap,
  resolveResizePreview,
  type DragClipSnapshot,
} from "@/ui/timeline/ClipDragHandler";
import { RULER_H } from "@/ui/timeline/timelineGeom";
import { makeProject } from "../helpers/makeProject";

function snapshot(patch: Partial<DragClipSnapshot> = {}): DragClipSnapshot {
  return {
    clipId: "clip-a",
    type: "midi",
    trackId: "instrument-a",
    startBeat: 0,
    lengthBeats: 4,
    offsetBeats: 0,
    playbackRate: 1,
    ...patch,
  };
}

describe("timeline clip editing geometry", () => {
  it("keeps multi-clip vertical offsets for compatible cross-track moves", () => {
    const project = makeProject({
      includeMaster: false,
      tracks: [
        { id: "instrument-a", type: "instrument", clips: [{ id: "clip-a", type: "midi" }] },
        { id: "instrument-b", type: "instrument", clips: [{ id: "clip-b", type: "midi" }] },
        { id: "instrument-c", type: "instrument" },
      ],
    });
    const result = mapClipPlacements(
      project,
      [snapshot(), snapshot({ clipId: "clip-b", trackId: "instrument-b", startBeat: 8 })],
      "clip-a",
      "instrument-b",
      2,
    );

    expect(result.valid).toBe(true);
    expect(result.placements.map(({ trackId, startBeat }) => ({ trackId, startBeat }))).toEqual([
      { trackId: "instrument-b", startBeat: 2 },
      { trackId: "instrument-c", startBeat: 10 },
    ]);
  });

  it("rejects incompatible audio-to-instrument placement", () => {
    const project = makeProject({
      includeMaster: false,
      tracks: [
        { id: "audio", type: "audio", clips: [{ id: "clip-a", type: "audio" }] },
        { id: "instrument", type: "instrument" },
      ],
    });
    const result = mapClipPlacements(
      project,
      [snapshot({ type: "audio", trackId: "audio" })],
      "clip-a",
      "instrument",
      0,
    );

    expect(result.valid).toBe(false);
    expect(isClipTrackCompatible("audio", "instrument")).toBe(false);
    expect(isClipTrackCompatible("pattern", "drum")).toBe(true);
  });

  it("magnetizes any moving edge to another clip within six pixels", () => {
    const project = makeProject({
      includeMaster: false,
      tracks: [
        {
          id: "instrument-a",
          type: "instrument",
          clips: [
            { id: "clip-a", type: "midi", startBeat: 0, lengthBeats: 4 },
            { id: "fixed", type: "midi", startBeat: 8, lengthBeats: 2 },
          ],
        },
      ],
    });
    const snapped = resolveMoveSnap(project, [snapshot()], 3.95, 100, "beat", false);
    const unsnapped = resolveMoveSnap(project, [snapshot()], 3.95, 100, "beat", true);

    expect(snapped.deltaBeats).toBeCloseTo(4);
    expect(snapped.snapGuideBeat).toBe(8);
    expect(unsnapped.deltaBeats).toBeCloseTo(3.95);
  });

  it("updates audio source offset during a non-destructive left trim", () => {
    const project = makeProject({
      tracks: [
        {
          id: "audio",
          type: "audio",
          clips: [{ id: "clip-a", type: "audio", startBeat: 4, lengthBeats: 4 }],
        },
      ],
    });
    const audio = snapshot({
      type: "audio",
      trackId: "audio",
      startBeat: 4,
      lengthBeats: 4,
      offsetBeats: 2,
      playbackRate: 2,
    });

    expect(resolveResizePreview(project, audio, "left", 5, 100, "beat", true)).toEqual({
      startBeat: 5,
      lengthBeats: 3,
      offsetBeats: 4,
    });
    expect(resolveResizePreview(project, audio, "left", 0, 100, "beat", true)).toEqual({
      startBeat: 3,
      lengthBeats: 5,
      offsetBeats: 0,
    });
  });

  it("selects only clips intersecting a scroll-aware marquee", () => {
    const project = makeProject({
      includeMaster: false,
      tracks: [
        {
          id: "first",
          type: "instrument",
          clips: [{ id: "first-clip", type: "midi", startBeat: 0, lengthBeats: 4 }],
        },
        {
          id: "second",
          type: "instrument",
          clips: [
            { id: "inside", type: "midi", startBeat: 6, lengthBeats: 2 },
            { id: "outside", type: "midi", startBeat: 12, lengthBeats: 2 },
          ],
        },
      ],
    });
    const secondTrackTop = RULER_H + 64;

    expect(findClipsInMarquee(project, 5, 9, secondTrackTop + 2, secondTrackTop + 50)).toEqual([
      "inside",
    ]);
  });
});
