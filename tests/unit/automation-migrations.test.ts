import { describe, expect, it } from "vitest";
import { migrateWithReport } from "@/model/migrations";
import { makeProject } from "../helpers/makeProject";

describe("automation migrations", () => {
  it("migrates v2 projects to v3 with an empty lane list", () => {
    const legacy = { ...makeProject(), version: 2 };
    delete (legacy as Partial<typeof legacy>).automation;
    const result = migrateWithReport(legacy);
    expect(result.project.version).toBe(3);
    expect(result.project.automation).toEqual([]);
  });

  it("recovers sorted unique lanes and reports invalid targets and points", () => {
    const raw = makeProject() as unknown as Record<string, unknown>;
    raw.automation = [
      {
        id: "volume",
        target: { kind: "trackVolume", trackId: "track-1" },
        points: [
          { beat: 4, value: 0, curve: "linear" },
          { beat: 0, value: -12, curve: "hold" },
          { beat: "bad", value: 1, curve: "ease" },
        ],
      },
      { id: "duplicate", target: { kind: "trackVolume", trackId: "track-1" }, points: [] },
      { id: "missing", target: { kind: "trackPan", trackId: "missing" }, points: [] },
    ];
    const result = migrateWithReport(raw);
    expect(result.project.automation).toHaveLength(1);
    expect(result.project.automation[0]?.points.map((point) => point.beat)).toEqual([0, 4]);
    expect(result.issues.some((issue) => issue.path.includes("points[2]"))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes("중복된 대상"))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes("존재하지 않는 트랙"))).toBe(true);
  });
});
