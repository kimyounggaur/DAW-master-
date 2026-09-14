import { describe, expect, it } from "vitest";
import { CURRENT_VERSION, migrate, migrateWithReport, ProjectMigrationError } from "@/model/migrations";
import { makeProject } from "../helpers/makeProject";

describe("project migrations", () => {
  it("sequentially upgrades a valid v1 project", () => {
    const legacy = { ...makeProject(), version: 1 };
    const migrated = migrate(legacy);

    expect(migrated.version).toBe(CURRENT_VERSION);
    expect(migrated.meta.title).toBe(legacy.meta.title);
    expect(Object.keys(migrated.clips)).toEqual(Object.keys(legacy.clips));
  });

  it("recovers usable tracks while reporting corrupt clips", () => {
    const raw = makeProject() as unknown as Record<string, unknown>;
    raw.clips = {
      ...(raw.clips as Record<string, unknown>),
      corrupt: { id: "corrupt", type: "audio", trackId: "missing" },
    };
    const result = migrateWithReport(raw);

    expect(result.recovered).toBe(true);
    expect(result.project.clips.corrupt).toBeUndefined();
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "clips.corrupt" }));
  });

  it("normalizes mismatched clip ids and keeps their track references usable", () => {
    const raw = makeProject() as unknown as Record<string, unknown>;
    const clips = raw.clips as Record<string, Record<string, unknown>>;
    const clip = clips["track-1-clip-1"]!;
    clip.id = "legacy-id";
    const tracks = raw.tracks as Array<Record<string, unknown>>;
    tracks[0]!.timelineClips = ["legacy-id"];

    const result = migrateWithReport(raw);

    expect(result.project.clips["track-1-clip-1"]?.id).toBe("track-1-clip-1");
    expect(result.project.tracks[0]?.timelineClips).toEqual(["track-1-clip-1"]);
    expect(result.issues).toContainEqual(expect.objectContaining({ path: "clips.track-1-clip-1.id" }));
  });

  it("skips duplicate tracks and damaged nested notes while listing both losses", () => {
    const raw = makeProject({
      notes: [
        { id: "valid", pitch: 60, startBeat: 0, lengthBeats: 1, velocity: 0.8 },
      ],
    }) as unknown as Record<string, unknown>;
    const tracks = raw.tracks as Array<Record<string, unknown>>;
    tracks.push({ ...tracks[0] });
    const clips = raw.clips as Record<string, Record<string, unknown>>;
    const notes = clips["track-1-clip-1"]!.notes as unknown[];
    notes.push({ id: "broken", pitch: "C4", startBeat: 1, lengthBeats: 1 });

    const result = migrateWithReport(raw);

    expect(result.project.tracks.filter((track) => track.id === "track-1")).toHaveLength(1);
    const migratedClip = result.project.clips["track-1-clip-1"];
    expect(migratedClip?.type === "midi" ? migratedClip.notes.map((note) => note.id) : []).toEqual(["valid"]);
    expect(result.issues.some((issue) => issue.path.includes("notes[1]"))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes("중복 트랙"))).toBe(true);
  });

  it("treats a missing version as legacy but rejects malformed version values", () => {
    const legacy = { ...makeProject() } as unknown as Record<string, unknown>;
    delete legacy.version;

    expect(migrate(legacy).version).toBe(CURRENT_VERSION);
    expect(() => migrate({ ...legacy, version: "1" })).toThrow(ProjectMigrationError);
  });

  it("fails clearly for unsupported or unrecoverable roots", () => {
    expect(() => migrate({ version: 99 })).toThrow(ProjectMigrationError);
    expect(() => migrate({ version: 1, tracks: [] })).toThrow(/복구할 수 있는 트랙/);
    expect(() => migrate("not a project")).toThrow(/최상위 형식/);
  });
});
