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

import { AUTOSAVE_DEBOUNCE_MS, startAutosave } from "@/storage/autosave";
import { useProjectStore } from "@/state/projectStore";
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
});
