import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetProjectFileStore, useProjectFileStore } from "@/state/projectFileStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { makeProject } from "../helpers/makeProject";

const bundle = vi.hoisted(() => ({
  exportProjectBundle: vi.fn(),
  importProjectBundle: vi.fn(),
}));
const projectFile = vi.hoisted(() => ({
  downloadProjectFile: vi.fn(),
  ensureFlowDawExtension: vi.fn((value: string) => `${value.replace(/\.flowdaw$/i, "")}.flowdaw`),
  isFlowDawFile: vi.fn((file: File) => file.name.toLowerCase().endsWith(".flowdaw")),
  pickProjectFileHandle: vi.fn(),
  supportsProjectFilePicker: vi.fn(() => false),
  writeProjectFile: vi.fn(),
}));
const recent = vi.hoisted(() => ({
  listRecentProjectSummaries: vi.fn(),
  loadRecentProject: vi.fn(),
}));
const db = vi.hoisted(() => ({ putProject: vi.fn() }));

vi.mock("@/storage/projectBundle", () => bundle);
vi.mock("@/storage/projectFile", () => projectFile);
vi.mock("@/storage/recentProjects", () => recent);
vi.mock("@/storage/indexeddb", () => db);

import {
  installProjectFileSession,
  markCurrentProjectFileClean,
  openProjectBundleFile,
  resetProjectFileSession,
  saveProjectFile,
} from "@/storage/projectFileSession";

describe("project file session", () => {
  let dispose: (() => void) | null = null;

  beforeEach(() => {
    resetProjectFileSession();
    resetProjectFileStore();
    useProjectStore.setState({
      project: makeProject({ id: "current", title: "Current" }),
      projectLoadRevision: 0,
    });
    useUiStore.setState({ toast: null });
    bundle.exportProjectBundle.mockReset();
    bundle.importProjectBundle.mockReset();
    projectFile.downloadProjectFile.mockReset();
    projectFile.pickProjectFileHandle.mockReset();
    projectFile.supportsProjectFilePicker.mockReset().mockReturnValue(false);
    projectFile.writeProjectFile.mockReset().mockResolvedValue(undefined);
    recent.listRecentProjectSummaries.mockReset().mockResolvedValue([]);
    recent.loadRecentProject.mockReset();
    db.putProject.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    dispose?.();
    dispose = null;
    resetProjectFileSession();
    resetProjectFileStore();
    vi.restoreAllMocks();
  });

  it("tracks immutable project changes and warns before unload only while dirty", () => {
    dispose = installProjectFileSession();
    expect(useProjectFileStore.getState().dirty).toBe(false);

    useProjectStore.getState().setTitle("Edited");
    expect(useProjectFileStore.getState().dirty).toBe(true);
    const dirtyEvent = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    markCurrentProjectFileClean();
    expect(useProjectFileStore.getState().dirty).toBe(false);
    const cleanEvent = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);
  });

  it("saves through the download fallback, maps progress, and marks the snapshot clean", async () => {
    dispose = installProjectFileSession();
    useProjectStore.getState().setTitle("Saved Copy");
    bundle.exportProjectBundle.mockImplementation(async (_project, options) => {
      options.onProgress?.({ phase: "reading", fraction: 0.5 });
      options.onProgress?.({ phase: "compressing", fraction: 1 });
      return { blob: new Blob(["bundle"]), missingSampleIds: [] };
    });

    await expect(saveProjectFile("save")).resolves.toBe(true);

    expect(projectFile.downloadProjectFile).toHaveBeenCalledWith(
      expect.any(Blob),
      "Saved Copy.flowdaw",
    );
    expect(useProjectFileStore.getState().dirty).toBe(false);
    expect(useProjectFileStore.getState().operation).toBeNull();
    expect(db.putProject).toHaveBeenCalledOnce();
  });

  it("keeps project-export copies separate from the current save baseline", async () => {
    dispose = installProjectFileSession();
    useProjectStore.getState().setTitle("Unsaved");
    bundle.exportProjectBundle.mockResolvedValue({
      blob: new Blob(["bundle"]),
      missingSampleIds: [],
    });

    await expect(saveProjectFile("export")).resolves.toBe(true);

    expect(useProjectFileStore.getState().dirty).toBe(true);
    expect(db.putProject).not.toHaveBeenCalled();
  });

  it("opens dropped .flowdaw files through the same validated import path", async () => {
    dispose = installProjectFileSession();
    const imported = makeProject({ id: "imported", title: "Imported" });
    bundle.importProjectBundle.mockResolvedValue({
      project: imported,
      recovered: false,
      issues: [],
      missingSampleIds: [],
    });
    const file = new File(["bundle"], "lesson.flowdaw", {
      type: "application/x-flowdaw",
    });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const dragEvent = (type: "dragenter" | "drop"): DragEvent => {
      const event = new DragEvent(type, { cancelable: true });
      // happy-dom currently ignores DragEventInit.dataTransfer, while browsers expose it.
      Object.defineProperty(event, "dataTransfer", { value: transfer });
      return event;
    };

    window.dispatchEvent(dragEvent("dragenter"));
    expect(useProjectFileStore.getState().dragActive).toBe(true);
    window.dispatchEvent(dragEvent("drop"));
    await vi.waitFor(() => {
      expect(bundle.importProjectBundle).toHaveBeenCalledOnce();
      expect(useProjectStore.getState().project.id).toBe("imported");
    });
    expect(useProjectFileStore.getState().dirty).toBe(false);
    expect(useProjectFileStore.getState().dragActive).toBe(false);
  });

  it("rejects non-project files before starting an operation", async () => {
    const file = new File(["audio"], "clip.wav", { type: "audio/wav" });
    await expect(openProjectBundleFile(file)).resolves.toBe(false);
    expect(bundle.importProjectBundle).not.toHaveBeenCalled();
    expect(useUiStore.getState().toast?.kind).toBe("error");
  });
});
