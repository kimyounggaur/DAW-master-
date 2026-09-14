import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeProject } from "../helpers/makeProject";

const db = vi.hoisted(() => ({
  getLatestProject: vi.fn(),
  getProject: vi.fn(),
  listRevisions: vi.fn(),
  putProject: vi.fn(),
  pushRevision: vi.fn(),
}));

vi.mock("@/storage/indexeddb", () => db);

import {
  AUTOSAVE_DEBOUNCE_MS,
  loadLatestProject,
  startAutosave,
} from "@/storage/autosave";
import { useProjectStore } from "@/state/projectStore";
import { useRecoveryNoticeStore } from "@/state/recoveryNoticeStore";
import { useUiStore } from "@/state/uiStore";

describe("autosave", () => {
  let stopAutosave: (() => void) | null = null;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_800_000_000_000));
    db.getLatestProject.mockReset().mockResolvedValue(null);
    db.getProject.mockReset().mockResolvedValue(null);
    db.listRevisions.mockReset().mockResolvedValue([]);
    db.putProject.mockReset().mockResolvedValue(undefined);
    db.pushRevision.mockReset().mockResolvedValue(undefined);
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    useUiStore.setState({ saveState: "idle", toast: null });
    useRecoveryNoticeStore.setState({ migrationIssues: [], recoveryCandidate: null });
  });

  afterEach(() => {
    stopAutosave?.();
    stopAutosave = null;
    warnSpy.mockRestore();
    vi.useRealTimers();
  });

  it("detects changes by project reference and serializes only on the debounced save", async () => {
    useProjectStore.setState({
      project: makeProject({ id: "reference-save" }),
      projectLoadRevision: 0,
    });
    stopAutosave = startAutosave();

    useProjectStore.setState({ projectLoadRevision: 1 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(db.putProject).not.toHaveBeenCalled();

    useProjectStore.getState().setTitle("Edited");
    const edited = useProjectStore.getState().project;
    expect(db.putProject).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);

    expect(db.putProject).toHaveBeenCalledOnce();
    const saved = db.putProject.mock.calls[0]?.[0];
    expect(saved).not.toBe(edited);
    expect(saved.tracks).toBe(edited.tracks);
    expect(saved.meta.title).toBe("Edited");
    expect(useUiStore.getState().saveState).toBe("saved");
  });

  it("creates revisions only after the deterministic five-minute interval", async () => {
    const now = Date.now();
    useProjectStore.setState({ project: makeProject({ id: "revision-save" }) });
    db.listRevisions.mockResolvedValue([
      { projectId: "revision-save", rev: 1, ts: now - 4 * 60 * 1000 },
    ]);
    stopAutosave = startAutosave();

    useProjectStore.getState().setTitle("First edit");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(db.pushRevision).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(61 * 1000);
    useProjectStore.getState().setTitle("Second edit");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(db.pushRevision).toHaveBeenCalledOnce();
  });

  it("publishes saving and error states through uiStore", async () => {
    useProjectStore.setState({ project: makeProject({ id: "failed-save" }) });
    db.putProject.mockRejectedValue(new Error("disk full"));
    stopAutosave = startAutosave();

    useProjectStore.getState().setTitle("Unsaved edit");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);

    expect(useUiStore.getState().saveState).toBe("error");
    expect(useUiStore.getState().toast?.kind).toBe("error");
  });

  it("migrates legacy IndexedDB projects before loading them", async () => {
    const legacy = { ...makeProject({ id: "legacy" }), version: 1 };
    db.getLatestProject.mockResolvedValue(legacy);

    await expect(loadLatestProject()).resolves.toBe(true);

    expect(useProjectStore.getState().project.version).toBe(2);
    expect(useProjectStore.getState().project.id).toBe("legacy");
  });

  it("publishes detailed recovery issues and reports unrecoverable projects", async () => {
    const recoverable = makeProject({ id: "recoverable" }) as unknown as Record<string, unknown>;
    recoverable.clips = {
      ...(recoverable.clips as Record<string, unknown>),
      broken: { id: "broken", type: "audio", trackId: "missing" },
    };
    db.getLatestProject.mockResolvedValueOnce(recoverable);

    await expect(loadLatestProject()).resolves.toBe(true);
    expect(useRecoveryNoticeStore.getState().migrationIssues).toContainEqual(
      expect.objectContaining({ path: "clips.broken" }),
    );

    db.getLatestProject.mockResolvedValueOnce({ version: 2, tracks: [] });
    await expect(loadLatestProject()).resolves.toBe(false);
    expect(useUiStore.getState().toast?.message).toMatch(/복구하지 못했습니다/);
  });
});
