import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  downloadProjectFile,
  ensureFlowDawExtension,
  isFlowDawFile,
  pickProjectFileHandle,
  supportsProjectFilePicker,
  writeProjectFile,
  type ProjectFileHandle,
} from "@/storage/projectFile";

describe("project file browser integration", () => {
  const originalPicker = Object.getOwnPropertyDescriptor(window, "showSaveFilePicker");
  const originalCreateObjectUrl = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    if (originalPicker) Object.defineProperty(window, "showSaveFilePicker", originalPicker);
    else Reflect.deleteProperty(window, "showSaveFilePicker");
    if (originalCreateObjectUrl) {
      Object.defineProperty(URL, "createObjectURL", originalCreateObjectUrl);
    } else {
      Reflect.deleteProperty(URL, "createObjectURL");
    }
    if (originalRevokeObjectUrl) {
      Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectUrl);
    } else {
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  it("normalizes portable .flowdaw names and recognizes project files", () => {
    expect(ensureFlowDawExtension("  Lesson: 01?.flowdaw ")).toBe("Lesson_ 01_.flowdaw");
    expect(ensureFlowDawExtension("... ")).toBe("flowdaw-project.flowdaw");
    expect(isFlowDawFile(new File([], "song.FLOWDAW"))).toBe(true);
    expect(isFlowDawFile(new File([], "song.zip"))).toBe(false);
  });

  it("uses the File System Access picker when available", async () => {
    const handle = {
      name: "picked.flowdaw",
      createWritable: vi.fn(),
    } as unknown as ProjectFileHandle;
    const picker = vi.fn().mockResolvedValue(handle);
    Object.defineProperty(window, "showSaveFilePicker", {
      configurable: true,
      value: picker,
    });

    expect(supportsProjectFilePicker()).toBe(true);
    await expect(pickProjectFileHandle("Lesson 1")).resolves.toBe(handle);
    expect(picker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: "Lesson 1.flowdaw" }),
    );
  });

  it("closes writable streams and aborts a failed write", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const abort = vi.fn().mockResolvedValue(undefined);
    const write = vi.fn().mockResolvedValue(undefined);
    const handle: ProjectFileHandle = {
      name: "project.flowdaw",
      createWritable: vi.fn().mockResolvedValue({ write, close, abort }),
    };
    const blob = new Blob(["project"]);

    await writeProjectFile(handle, blob);
    expect(write).toHaveBeenCalledWith(blob);
    expect(close).toHaveBeenCalledOnce();

    const failure = new Error("disk full");
    write.mockRejectedValueOnce(failure);
    await expect(writeProjectFile(handle, blob)).rejects.toBe(failure);
    expect(abort).toHaveBeenCalledWith(failure);
  });

  it("revokes fallback download URLs after dispatching the click", () => {
    const createObjectUrl = vi.fn(() => "blob:project");
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectUrl,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectUrl,
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    downloadProjectFile(new Blob(["project"]), "Session");

    expect(click).toHaveBeenCalledOnce();
    expect(document.querySelector('a[download="Session.flowdaw"]')).toBeNull();
    expect(revokeObjectUrl).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:project");
  });
});
