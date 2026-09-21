import { describe, expect, it } from "vitest";
import { MidiRecordingSession } from "@/audio/midi";

describe("MIDI recording buffer", () => {
  it("creates relative, sorted note data for every nonempty armed track", () => {
    const recording = new MidiRecordingSession(4);
    recording.noteOn("voice-b", "track-2", 67, 0.4, 5);
    recording.noteOn("voice-a", "track-1", 64, 0.8, 4.5);
    recording.noteOff("voice-a", 5.25);
    recording.noteOff("voice-b", 6);

    expect(recording.finish(6)).toEqual([
      {
        trackId: "track-2",
        startBeat: 4,
        lengthBeats: 2,
        notes: [{ pitch: 67, startBeat: 1, lengthBeats: 1, velocity: 0.4 }],
      },
      {
        trackId: "track-1",
        startBeat: 4,
        lengthBeats: 2,
        notes: [{ pitch: 64, startBeat: 0.5, lengthBeats: 0.75, velocity: 0.8 }],
      },
    ]);
  });

  it("closes held notes at stop and enforces nonzero note and clip lengths", () => {
    const recording = new MidiRecordingSession(10);
    recording.noteOn("held", "track-1", 60, 1, 10);
    const [capture] = recording.finish(10);

    expect(capture?.lengthBeats).toBe(0.25);
    expect(capture?.notes[0]?.lengthBeats).toBe(1 / 64);
    expect(recording.finish(20)).toEqual([]);
  });

  it("keeps note timing monotonic across a folded loop coordinate", () => {
    const recording = new MidiRecordingSession(4, 12);
    recording.noteOn("loop-note", "track-1", 60, 0.75, 15.5);
    recording.noteOff("loop-note", 16.5);

    expect(recording.finish(17)).toEqual([
      {
        trackId: "track-1",
        startBeat: 4,
        lengthBeats: 5,
        notes: [{ pitch: 60, startBeat: 3.5, lengthBeats: 1, velocity: 0.75 }],
      },
    ]);
  });

  it("ignores count-in input before an exact AudioContext start boundary", () => {
    const recording = new MidiRecordingSession(8, 8, 12);
    recording.noteOn("early", "track-1", 60, 1, 7.9, 11.95);
    recording.noteOn("on-time", "track-1", 64, 0.8, 8, 12);
    recording.noteOff("on-time", 9);

    expect(recording.finish(9).at(0)?.notes).toEqual([
      { pitch: 64, startBeat: 0, lengthBeats: 1, velocity: 0.8 },
    ]);
  });
});
