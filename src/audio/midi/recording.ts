export interface RecordedMidiNote {
  pitch: number;
  startBeat: number;
  lengthBeats: number;
  velocity: number;
}

export interface RecordedMidiTrack {
  trackId: string;
  startBeat: number;
  lengthBeats: number;
  notes: RecordedMidiNote[];
}

interface AbsoluteRecordedNote {
  pitch: number;
  startBeat: number;
  endBeat: number | null;
  velocity: number;
}

const MIN_NOTE_BEATS = 1 / 64;
const MIN_CLIP_BEATS = 0.25;

/** Mutable, UI-independent capture buffer for one transport record pass. */
export class MidiRecordingSession {
  readonly startBeat: number;
  private readonly captureStartBeat: number;
  private readonly captureStartContextTime: number | null;
  private readonly notesByTrack = new Map<string, AbsoluteRecordedNote[]>();
  private readonly openNotes = new Map<string, AbsoluteRecordedNote>();
  private finished = false;

  constructor(
    startBeat: number,
    captureStartBeat = startBeat,
    captureStartContextTime: number | null = null,
  ) {
    this.startBeat = Number.isFinite(startBeat) ? Math.max(0, startBeat) : 0;
    this.captureStartBeat = Number.isFinite(captureStartBeat) ? captureStartBeat : this.startBeat;
    this.captureStartContextTime =
      captureStartContextTime !== null && Number.isFinite(captureStartContextTime)
        ? captureStartContextTime
        : null;
  }

  /** Map a monotonic capture coordinate onto the visible arrangement start. */
  private projectBeat(captureBeat: number): number {
    if (!Number.isFinite(captureBeat)) return this.startBeat;
    return this.startBeat + Math.max(0, captureBeat - this.captureStartBeat);
  }

  noteOn(
    voiceId: string,
    trackId: string,
    pitch: number,
    velocity: number,
    beat: number,
    contextTime: number | null = null,
  ): void {
    if (this.finished || this.openNotes.has(voiceId)) return;
    if (
      this.captureStartContextTime !== null &&
      contextTime !== null &&
      contextTime < this.captureStartContextTime
    ) {
      return;
    }
    const note: AbsoluteRecordedNote = {
      pitch: Math.max(0, Math.min(127, Math.round(pitch))),
      startBeat: this.projectBeat(beat),
      endBeat: null,
      velocity: Math.max(0, Math.min(1, Number.isFinite(velocity) ? velocity : 0)),
    };
    const trackNotes = this.notesByTrack.get(trackId) ?? [];
    trackNotes.push(note);
    this.notesByTrack.set(trackId, trackNotes);
    this.openNotes.set(voiceId, note);
  }

  noteOff(voiceId: string, beat: number): void {
    const note = this.openNotes.get(voiceId);
    if (!note) return;
    note.endBeat = Math.max(note.startBeat + MIN_NOTE_BEATS, this.projectBeat(beat));
    this.openNotes.delete(voiceId);
  }

  finish(stopBeat: number): RecordedMidiTrack[] {
    if (this.finished) return [];
    this.finished = true;
    const safeStopBeat = this.projectBeat(stopBeat);
    for (const [voiceId, note] of this.openNotes) {
      note.endBeat = Math.max(note.startBeat + MIN_NOTE_BEATS, safeStopBeat);
      this.openNotes.delete(voiceId);
    }

    const captures: RecordedMidiTrack[] = [];
    for (const [trackId, absoluteNotes] of this.notesByTrack) {
      if (absoluteNotes.length === 0) continue;
      const endBeat = absoluteNotes.reduce(
        (maximum, note) => Math.max(maximum, note.endBeat ?? safeStopBeat),
        safeStopBeat,
      );
      const lengthBeats = Math.max(MIN_CLIP_BEATS, endBeat - this.startBeat);
      const notes = absoluteNotes
        .map(
          (note): RecordedMidiNote => ({
            pitch: note.pitch,
            startBeat: Math.max(0, note.startBeat - this.startBeat),
            lengthBeats: Math.max(MIN_NOTE_BEATS, (note.endBeat ?? safeStopBeat) - note.startBeat),
            velocity: note.velocity,
          }),
        )
        .sort((left, right) => left.startBeat - right.startBeat || left.pitch - right.pitch);
      captures.push({
        trackId,
        startBeat: this.startBeat,
        lengthBeats,
        notes,
      });
    }
    this.openNotes.clear();
    return captures;
  }
}
