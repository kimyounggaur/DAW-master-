import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectShareButton } from "@/ui/common/ProjectShareButton";
import { useUiStore } from "@/state/uiStore";

const mocks = vi.hoisted(() => ({
  prepareProjectShare: vi.fn(),
  canShareProjectFile: vi.fn(),
  shareOrDownloadProject: vi.fn(),
}));

vi.mock("@/storage/projectFileSession", () => ({
  prepareProjectShare: mocks.prepareProjectShare,
}));
vi.mock("@/storage/projectShare", () => ({
  canShareProjectFile: mocks.canShareProjectFile,
  shareOrDownloadProject: mocks.shareOrDownloadProject,
}));

describe("ProjectShareButton", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      value: true,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    mocks.prepareProjectShare.mockReset().mockResolvedValue({
      file: new File(["project"], "Lesson.flowdaw"),
      projectTitle: "Lesson",
    });
    mocks.canShareProjectFile.mockReset().mockReturnValue(false);
    mocks.shareOrDownloadProject.mockReset().mockResolvedValue("downloaded");
    useUiStore.setState({ toast: null });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("prepares a bundle and exposes an explicit download fallback", async () => {
    act(() => root.render(<ProjectShareButton />));
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="공유"]');
    trigger?.focus();
    await act(async () => trigger?.click());

    expect(mocks.prepareProjectShare).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    const action = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "파일 다운로드",
    );
    expect(document.activeElement).toBe(action);

    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => trigger?.click());
    const reopenedAction = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "파일 다운로드",
    );
    await act(async () => reopenedAction?.click());
    expect(mocks.shareOrDownloadProject).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("reports bundle preparation failures without an unhandled rejection", async () => {
    mocks.prepareProjectShare.mockRejectedValueOnce(new Error("OPFS unavailable"));
    act(() => root.render(<ProjectShareButton />));
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="공유"]');

    await act(async () => trigger?.click());

    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(useUiStore.getState().toast).toMatchObject({
      kind: "error",
      message: "공유 파일을 준비하지 못했습니다.",
    });
    expect(trigger?.disabled).toBe(false);
  });

  it("keeps the prepared dialog open and reports action failures", async () => {
    mocks.shareOrDownloadProject.mockRejectedValueOnce(new Error("download failed"));
    act(() => root.render(<ProjectShareButton />));
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="공유"]');
    await act(async () => trigger?.click());
    const action = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "파일 다운로드",
    );

    await act(async () => action?.click());

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(useUiStore.getState().toast).toMatchObject({
      kind: "error",
      message: "프로젝트를 공유하거나 다운로드하지 못했습니다.",
    });
    expect(action?.disabled).toBe(false);
  });
});
