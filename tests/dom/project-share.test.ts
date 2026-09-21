import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  canShareProjectFile,
  shareOrDownloadProject,
  type PreparedProjectShare,
} from "@/storage/projectShare";

const downloadProjectFile = vi.hoisted(() => vi.fn());

vi.mock("@/storage/projectFile", () => ({ downloadProjectFile }));

function prepared(): PreparedProjectShare {
  return {
    file: new File(["project"], "Lesson.flowdaw", { type: "application/x-flowdaw" }),
    projectTitle: "Lesson",
  };
}

beforeEach(() => downloadProjectFile.mockReset());

describe("project share", () => {
  it("uses Web Share for supported .flowdaw files", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const target = { canShare: vi.fn(() => true), share };

    expect(canShareProjectFile(prepared(), target)).toBe(true);
    await expect(shareOrDownloadProject(prepared(), target, document)).resolves.toBe("shared");
    expect(share).toHaveBeenCalledWith(
      expect.objectContaining({ files: [expect.objectContaining({ name: "Lesson.flowdaw" })] }),
    );
    expect(downloadProjectFile).not.toHaveBeenCalled();
  });

  it("falls back to download when file sharing is unavailable or fails", async () => {
    await expect(shareOrDownloadProject(prepared(), {}, document)).resolves.toBe("downloaded");
    expect(downloadProjectFile).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Lesson.flowdaw" }),
      "Lesson.flowdaw",
      document,
    );

    downloadProjectFile.mockClear();
    const target = {
      canShare: vi.fn(() => true),
      share: vi.fn().mockRejectedValue(new Error("blocked")),
    };
    await expect(shareOrDownloadProject(prepared(), target, document)).resolves.toBe("downloaded");
    expect(downloadProjectFile).toHaveBeenCalledOnce();
  });

  it("does not download after the user cancels the native share sheet", async () => {
    const target = {
      canShare: vi.fn(() => true),
      share: vi.fn().mockRejectedValue(new DOMException("cancelled", "AbortError")),
    };
    await expect(shareOrDownloadProject(prepared(), target, document)).resolves.toBe("cancelled");
    expect(downloadProjectFile).not.toHaveBeenCalled();
  });
});
