import { describe, expect, it } from "vitest";
import type { Note } from "@/model/note";
import {
  isPitchInScale,
  quantizeGridBeats,
  quantizeNotes,
  selectedNoteIdsInRect,
  snapNoteBeat,
} from "@/ui/pianoRoll/noteEditing";

const notes: Note[] = [
  { id: "a", pitch: 60, startBeat: 0.19, lengthBeats: 0.5, velocity: 0.8 },
  { id: "b", pitch: 61, startBeat: 0.61, lengthBeats: 0.25, velocity: 0.7 },
];

describe("piano-roll note editing", () => {
  it("supports straight and triplet quantize grids", () => {
    expect(quantizeGridBeats("1/32")).toBe(0.125);
    expect(quantizeGridBeats("1/8T")).toBeCloseTo(1 / 3);
    expect(snapNoteBeat(0.49, "1/16T")).toBeCloseTo(0.5);
  });

  it("blends toward the grid by quantize strength", () => {
    const [note] = quantizeNotes(notes.slice(0, 1), new Set(), "1/16", 0.5);
    expect(note?.startBeat).toBeCloseTo(0.22);
  });

  it("quantizes only selected notes when there is a selection", () => {
    const result = quantizeNotes(notes, new Set(["b"]), "1/8", 1);
    expect(result[0]).toBe(notes[0]);
    expect(result[1]?.startBeat).toBe(0.5);
  });

  it("detects pitches outside the project scale", () => {
    expect(isPitchInScale(60, { tonic: "C", scale: "major" })).toBe(true);
    expect(isPitchInScale(61, { tonic: "C", scale: "major" })).toBe(false);
    expect(isPitchInScale(-1, { tonic: "B", scale: "major" })).toBe(true);
  });

  it("selects every note intersecting a marquee", () => {
    const selected = selectedNoteIdsInRect(
      notes,
      (note) => ({
        x: note.id === "a" ? 5 : 30,
        y: 5,
        width: 10,
        height: 10,
      }),
      { x: 10, y: 0, width: 25, height: 20 },
    );
    expect(selected).toEqual(["a", "b"]);
  });
});

