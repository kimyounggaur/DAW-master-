import { describe, expect, it } from "vitest";
import { collectEvents } from "@/audio/clipEvents";
import type { Step } from "@/model/note";
import { makeProject } from "../helpers/makeProject";

function stepsWithHit(row: number, step: number): Step[][] {
  const rows = Array.from({ length: 8 }, () =>
    Array.from({ length: 16 }, () => ({
      on: false,
      velocity: 0.8,
      micro: 0,
    })),
  );
  const cell = rows[row]?.[step];
  if (cell) Object.assign(cell, { on: true, velocity: 0.65, micro: 12 });
  return rows;
}

describe("shared clip event collection", () => {
  it("collects timeline note, drum, audio and metronome events deterministically", () => {
    const project = makeProject({
      timeSig: [4, 4],
      tracks: [
        {
          id: "synth",
          type: "instrument",
          clips: [
            {
              id: "notes",
              type: "midi",
              startBeat: 1,
              notes: [
                {
                  id: "note-1",
                  pitch: 64,
                  velocity: 0.7,
                  startBeat: 0.5,
                  lengthBeats: 1,
                },
              ],
            },
          ],
        },
        {
          id: "drums",
          type: "drum",
          clips: [
            {
              id: "beat",
              type: "pattern",
              startBeat: 0,
              steps: stepsWithHit(2, 3),
              swing: 0.25,
            },
          ],
        },
        {
          id: "audio",
          type: "audio",
          clips: [
            {
              id: "sample",
              type: "audio",
              startBeat: 0,
              lengthBeats: 4,
              offsetBeats: 0.5,
            },
          ],
        },
      ],
    });
    const events = collectEvents(project, 0, 4, {
      includeLauncher: false,
      includeMetronome: true,
    });

    const note = events.find((event) => event.kind === "note");
    const drum = events.find((event) => event.kind === "drum");
    const audio = events.find((event) => event.kind === "audio");
    const clicks = events.filter((event) => event.kind === "metronome");
    expect(note).toMatchObject({ beat: 1.5, endBeat: 2.5, pitch: 64 });
    expect(drum).toMatchObject({
      beat: 0.8125,
      row: 2,
      velocity: 0.65,
      timeOffsetSeconds: 0.012,
    });
    expect(audio).toMatchObject({
      beat: 0,
      localFromBeat: 0,
      localToBeat: 4,
    });
    expect(clicks.map((event) => [event.beat, event.accent])).toEqual([
      [0, true],
      [1, false],
      [2, false],
      [3, false],
    ]);
    expect(events.map((event) => event.beat)).toEqual(
      [...events.map((event) => event.beat)].sort((a, b) => a - b),
    );
  });

  it("splits active and pending launcher occurrences at the raw switch beat", () => {
    const project = makeProject({
      tracks: [
        {
          id: "synth",
          type: "instrument",
          clips: [
            {
              id: "a",
              type: "midi",
              lengthBeats: 1,
              notes: [
                { id: "a-note", pitch: 60, velocity: 1, startBeat: 0, lengthBeats: 0.5 },
              ],
            },
            {
              id: "b",
              type: "midi",
              lengthBeats: 1,
              notes: [
                { id: "b-note", pitch: 72, velocity: 1, startBeat: 0, lengthBeats: 0.5 },
              ],
            },
          ],
        },
      ],
      includeMaster: false,
    });
    const track = project.tracks[0];
    if (!track) throw new Error("launcher fixture is missing its track");
    track.timelineClips = [];

    const events = collectEvents(project, 0, 4, {
      includeLauncher: true,
      includeMetronome: false,
      launcher: {
        active: {
          synth: { clipId: "a", launchedAtBeat: 0, launchId: "launch-a" },
        },
        pending: {
          synth: { clipId: "b", launchAtBeat: 2, launchId: "launch-b" },
        },
        rawFromBeat: 0,
        rawToBeat: 4,
        rawBeatOffset: 0,
      },
    });
    const notes = events.filter((event) => event.kind === "note");
    expect(notes.map((event) => [event.clipId, event.beat])).toEqual([
      ["a", 0],
      ["a", 1],
      ["b", 2],
      ["b", 3],
    ]);
    expect(notes.every((event) => event.source === "launcher")).toBe(true);
  });

  it("expands offline launcher slots one scene at a time only when requested", () => {
    const project = makeProject({
      tracks: [
        {
          id: "synth",
          type: "instrument",
          clips: [
            {
              id: "loop",
              type: "midi",
              lengthBeats: 1,
              notes: [
                { id: "n", pitch: 60, velocity: 1, startBeat: 0, lengthBeats: 0.25 },
              ],
            },
          ],
          launcherSlots: ["loop"],
        },
      ],
      includeMaster: false,
    });
    const track = project.tracks[0];
    if (!track) throw new Error("launcher fixture is missing its track");
    track.timelineClips = [];

    expect(
      collectEvents(project, 0, 4, {
        includeLauncher: false,
        includeMetronome: false,
      }),
    ).toEqual([]);
    const launcher = collectEvents(project, 0, 4, {
      includeLauncher: true,
      includeMetronome: false,
    });
    expect(
      launcher
        .filter((event) => event.kind === "note")
        .map((event) => event.beat),
    ).toEqual([0, 1, 2, 3]);
  });
});
