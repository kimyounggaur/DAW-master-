import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RECOVERY_SESSION_STORAGE_KEY,
  REVISION_SNAPSHOT_INTERVAL_MS,
  captureRevisionSnapshotIfDue,
  findRecoveryCandidate,
  startRecoverySession,
  startRevisionSnapshots,
  type RecoveryPersistence,
  type RecoverySessionMarker,
} from "@/storage/recovery";
import { estimateStoragePressure } from "@/storage/storageHealth";
import { makeProject } from "../helpers/makeProject";

class MemoryStorage {
  readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

function persistence(
  revisions: Awaited<ReturnType<RecoveryPersistence["listRevisions"]>> = [],
): RecoveryPersistence {
  return {
    listRevisions: vi.fn(async () => revisions),
    pushRevision: vi.fn(async () => undefined),
  };
}

describe("crash recovery", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("writes a dirty marker immediately and a clean marker on disposal", () => {
    const storage = new MemoryStorage();
    const first = startRecoverySession("project-a", {
      storage,
      now: () => 100,
      sessionId: () => "session-a",
    });
    expect(first.previousSession).toBeNull();
    expect(JSON.parse(storage.getItem(RECOVERY_SESSION_STORAGE_KEY)!)).toMatchObject({
      sessionId: "session-a",
      projectId: "project-a",
      clean: false,
    });

    first.dispose();
    expect(JSON.parse(storage.getItem(RECOVERY_SESSION_STORAGE_KEY)!)).toMatchObject({
      clean: true,
      closedAt: 100,
    });
  });

  it("reports the preceding unclean session without letting an old handle overwrite a new one", () => {
    const storage = new MemoryStorage();
    const first = startRecoverySession("project-a", {
      storage,
      sessionId: () => "session-a",
    });
    const second = startRecoverySession("project-a", {
      storage,
      sessionId: () => "session-b",
    });

    expect(second.previousSession).toMatchObject({
      sessionId: "session-a",
      clean: false,
    });
    first.dispose();
    expect(JSON.parse(storage.getItem(RECOVERY_SESSION_STORAGE_KEY)!)).toMatchObject({
      sessionId: "session-b",
      clean: false,
    });
    second.dispose();
  });

  it("chooses the newest revision only after an unclean matching session", async () => {
    const oldProject = makeProject({ id: "project-a", title: "Old" });
    const latestProject = makeProject({ id: "project-a", title: "Latest" });
    const db = persistence([
      { projectId: "project-a", rev: 1, ts: 100, project: oldProject },
      { projectId: "project-a", rev: 2, ts: 300, project: latestProject },
    ]);
    const previous: RecoverySessionMarker = {
      version: 1,
      sessionId: "crashed",
      projectId: "project-a",
      startedAt: 50,
      clean: false,
    };

    await expect(findRecoveryCandidate("project-a", 200, previous, db)).resolves.toEqual({
      projectId: "project-a",
      revision: 2,
      snapshotAt: 300,
      project: latestProject,
      isNewerThanCurrentProject: true,
    });
    await expect(
      findRecoveryCandidate("project-a", 200, { ...previous, clean: true }, db),
    ).resolves.toBeNull();
  });

  it("captures no more often than the five-minute IndexedDB interval", async () => {
    const project = makeProject({ id: "project-a" });
    const now = 1_000_000;
    const recent = persistence([
      {
        projectId: project.id,
        rev: 1,
        ts: now - REVISION_SNAPSHOT_INTERVAL_MS + 1,
        project,
      },
    ]);
    await expect(captureRevisionSnapshotIfDue(project, now, recent)).resolves.toBe(false);
    expect(recent.pushRevision).not.toHaveBeenCalled();

    const due = persistence([
      {
        projectId: project.id,
        rev: 1,
        ts: now - REVISION_SNAPSHOT_INTERVAL_MS,
        project,
      },
    ]);
    await expect(captureRevisionSnapshotIfDue(project, now, due)).resolves.toBe(true);
    expect(due.pushRevision).toHaveBeenCalledWith(project);
  });

  it("serializes scheduled snapshots and skips an unchanged project reference", async () => {
    vi.useFakeTimers();
    let project = makeProject({ id: "scheduled" });
    const db = persistence();
    const stop = startRevisionSnapshots(() => project, db, 1000);

    await vi.advanceTimersByTimeAsync(1000);
    expect(db.pushRevision).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(db.pushRevision).toHaveBeenCalledTimes(1);

    project = { ...project, meta: { ...project.meta, title: "Changed" } };
    await vi.advanceTimersByTimeAsync(1000);
    expect(db.pushRevision).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("storage pressure", () => {
  it("warns only when usage is greater than eighty percent", async () => {
    await expect(
      estimateStoragePressure({ estimate: async () => ({ usage: 80, quota: 100 }) }),
    ).resolves.toMatchObject({ ratio: 0.8, overThreshold: false });
    await expect(
      estimateStoragePressure({ estimate: async () => ({ usage: 81, quota: 100 }) }),
    ).resolves.toMatchObject({ ratio: 0.81, overThreshold: true });
  });

  it("degrades safely when the estimate API is absent or invalid", async () => {
    await expect(estimateStoragePressure(null)).resolves.toMatchObject({
      supported: false,
      overThreshold: false,
    });
    await expect(
      estimateStoragePressure({ estimate: async () => ({ usage: 10, quota: 0 }) }),
    ).resolves.toMatchObject({
      supported: true,
      ratio: null,
      overThreshold: false,
    });
  });
});
