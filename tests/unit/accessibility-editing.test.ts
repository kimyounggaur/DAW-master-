import { describe, expect, it } from "vitest";
import type { Note } from "@/model/note";
import { midiNoteName, moveNoteByKeyboard } from "@/ui/pianoRoll/noteEditing";
import { resolveAccessibleClipMove } from "@/ui/timeline/TimelineAccessibility";
import { makeProject } from "../helpers/makeProject";

describe("accessible editing helpers", () => {
  it("moves clips by the active snap and clamps the arrangement start", () => {
    const project = makeProject({
      tracks: [
        {
          id: "instrument-a",
          type: "instrument",
          clips: [{ id: "clip-a", type: "midi", startBeat: 0.25 }],
        },
      ],
    });

    expect(resolveAccessibleClipMove(project, "clip-a", "left", "beat")).toEqual({
      startBeat: 0,
      trackId: "instrument-a",
    });
    expect(resolveAccessibleClipMove(project, "clip-a", "right", "1/16")).toEqual({
      startBeat: 0.5,
      trackId: "instrument-a",
    });
  });

  it("skips incompatible tracks when moving a clip vertically", () => {
    const project = makeProject({
      tracks: [
        {
          id: "instrument-a",
          type: "instrument",
          clips: [{ id: "clip-a", type: "midi", startBeat: 2 }],
        },
        { id: "audio", type: "audio" },
        { id: "instrument-b", type: "instrument" },
      ],
    });

    expect(resolveAccessibleClipMove(project, "clip-a", "down", "beat")).toEqual({
      startBeat: 2,
      trackId: "instrument-b",
    });
  });

  it("names and moves notes without leaving supported pitch or time bounds", () => {
    const note: Note = {
      id: "note-a",
      pitch: 60,
      startBeat: 0,
      lengthBeats: 0.5,
      velocity: 0.8,
    };

    expect(midiNoteName(note.pitch)).toBe("C4");
    expect(moveNoteByKeyboard(note, "left", "1/16").startBeat).toBe(0);
    expect(moveNoteByKeyboard(note, "right", "1/16").startBeat).toBe(0.25);
    expect(moveNoteByKeyboard(note, "up", "1/16").pitch).toBe(61);
    expect(moveNoteByKeyboard({ ...note, pitch: 0 }, "down", "1/16").pitch).toBe(0);
    expect(moveNoteByKeyboard({ ...note, pitch: 95 }, "up", "1/16").pitch).toBe(95);
  });
});
