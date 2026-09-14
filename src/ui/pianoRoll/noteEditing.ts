import type { Note } from "@/model/note";
import type { Pitch, Scale } from "@/model/project";

export type QuantizeGrid = "1/8" | "1/16" | "1/32" | "1/8T" | "1/16T";
export type NoteMoveDirection = "left" | "right" | "up" | "down";

const GRID_BEATS: Record<QuantizeGrid, number> = {
  "1/8": 0.5,
  "1/16": 0.25,
  "1/32": 0.125,
  "1/8T": 1 / 3,
  "1/16T": 1 / 6,
};

const SCALE_INTERVALS: Record<Scale, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  locrian: [0, 1, 3, 5, 6, 8, 10],
};

const PITCH_INDEX: Record<Pitch, number> = {
  C: 0,
  "C#": 1,
  D: 2,
  "D#": 3,
  E: 4,
  F: 5,
  "F#": 6,
  G: 7,
  "G#": 8,
  A: 9,
  "A#": 10,
  B: 11,
};

export function quantizeGridBeats(grid: QuantizeGrid): number {
  return GRID_BEATS[grid];
}

export function snapNoteBeat(beat: number, grid: QuantizeGrid): number {
  const size = quantizeGridBeats(grid);
  return Math.round(beat / size) * size;
}

export function midiNoteName(pitch: number): string {
  const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  const normalized = Math.max(0, Math.min(127, Math.round(pitch)));
  return `${names[normalized % 12]}${Math.floor(normalized / 12) - 1}`;
}

export function moveNoteByKeyboard(
  note: Note,
  direction: NoteMoveDirection,
  grid: QuantizeGrid,
  maxPitch = 95,
): Note {
  if (direction === "left" || direction === "right") {
    const delta = quantizeGridBeats(grid) * (direction === "left" ? -1 : 1);
    return { ...note, startBeat: Math.max(0, note.startBeat + delta) };
  }
  const delta = direction === "up" ? 1 : -1;
  return { ...note, pitch: Math.max(0, Math.min(maxPitch, note.pitch + delta)) };
}

export function quantizeNotes(
  notes: readonly Note[],
  selectedIds: ReadonlySet<string>,
  grid: QuantizeGrid,
  strength: number,
): Note[] {
  const amount = Math.max(0, Math.min(1, strength));
  const applyToAll = selectedIds.size === 0;
  return notes.map((note) => {
    if (!applyToAll && !selectedIds.has(note.id)) return note;
    const target = snapNoteBeat(note.startBeat, grid);
    const startBeat = Math.max(0, note.startBeat + (target - note.startBeat) * amount);
    return startBeat === note.startBeat ? note : { ...note, startBeat };
  });
}

export function isPitchInScale(pitch: number, key: { tonic: Pitch; scale: Scale }): boolean {
  const pitchClass = ((pitch % 12) + 12) % 12;
  const tonic = PITCH_INDEX[key.tonic];
  return SCALE_INTERVALS[key.scale].some((interval) => (interval + tonic) % 12 === pitchClass);
}

export function selectedNoteIdsInRect(
  notes: readonly Note[],
  noteRect: (note: Note) => { x: number; y: number; width: number; height: number },
  rect: { x: number; y: number; width: number; height: number },
): string[] {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const result: string[] = [];
  for (const note of notes) {
    const candidate = noteRect(note);
    if (
      candidate.x < right &&
      candidate.x + candidate.width > rect.x &&
      candidate.y < bottom &&
      candidate.y + candidate.height > rect.y
    ) {
      result.push(note.id);
    }
  }
  return result;
}
