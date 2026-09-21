import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeProject } from "../helpers/makeProject";

const db = vi.hoisted(() => ({
  getProject: vi.fn(),
  listProjects: vi.fn(),
}));

vi.mock("@/storage/indexeddb", () => db);

import { listRecentProjectSummaries, loadRecentProject } from "@/storage/recentProjects";

describe("recent projects", () => {
  beforeEach(() => {
    db.getProject.mockReset();
    db.listProjects.mockReset();
  });

  it("sorts compact project metadata without retaining project bodies", async () => {
    const older = makeProject({ id: "older", title: "Older" });
    const newer = makeProject({
      id: "newer",
      title: "Newer",
      tracks: [
        { id: "audio", type: "audio" },
        { id: "bus", type: "bus" },
        { id: "metro", type: "instrument", name: "Metronome" },
      ],
    });
    db.listProjects.mockResolvedValue([
      { id: older.id, title: older.meta.title, updatedAt: 10, project: older },
      { id: newer.id, title: newer.meta.title, updatedAt: 20, project: newer },
    ]);

    await expect(listRecentProjectSummaries(1)).resolves.toEqual([
      {
        id: "newer",
        title: "Newer",
        updatedAt: 20,
        trackCount: 2,
      },
    ]);
  });

  it("validates and migrates a project before returning it", async () => {
    const legacy = { ...makeProject({ id: "legacy" }), version: 1 };
    db.getProject.mockResolvedValue(legacy);

    const result = await loadRecentProject("legacy");

    expect(result?.project.version).toBe(3);
    expect(result?.project.id).toBe("legacy");
  });

  it("returns null for a removed recent project", async () => {
    db.getProject.mockResolvedValue(null);
    await expect(loadRecentProject("missing")).resolves.toBeNull();
  });
});
