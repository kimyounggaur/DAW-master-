import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetProjectFileStore, useProjectFileStore } from "@/state/projectFileStore";
import { FileMenu } from "@/ui/common/FileMenu";

const session = vi.hoisted(() => ({
  createNewProject: vi.fn(),
  openProjectBundleFile: vi.fn(),
  openRecentProject: vi.fn(),
  refreshRecentProjects: vi.fn(),
  saveProjectFile: vi.fn(),
}));

vi.mock("@/storage/projectFileSession", () => session);

describe("FileMenu", () => {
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
    resetProjectFileStore();
    useProjectFileStore.setState({
      dirty: true,
      recentProjects: [
        {
          id: "recent-1",
          title: "최근 수업",
          updatedAt: new Date("2026-09-14T09:00:00Z").getTime(),
          trackCount: 4,
        },
      ],
    });
    for (const mock of Object.values(session)) {
      mock.mockReset().mockResolvedValue(undefined);
    }
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetProjectFileStore();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("exposes file actions and recent metadata as an accessible menu", () => {
    act(() => root.render(<FileMenu />));
    const trigger = container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]');
    expect(trigger?.textContent).toContain("저장되지 않은 변경 있음");
    act(() => trigger?.click());

    const menu = container.querySelector<HTMLElement>('[role="menu"]');
    const labels = [...container.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent,
    );
    expect(menu?.getAttribute("aria-label")).toBe("프로젝트 파일");
    expect(labels).toEqual(
      expect.arrayContaining([
        expect.stringContaining("새 프로젝트"),
        expect.stringContaining("열기 (.flowdaw)"),
        expect.stringContaining("프로젝트 내보내기 (.flowdaw)"),
        expect.stringContaining("최근 수업"),
        expect.stringContaining("트랙 4개"),
      ]),
    );
    expect(session.refreshRecentProjects).toHaveBeenCalledOnce();
    expect(container.querySelector<HTMLInputElement>('input[type="file"]')?.accept).toContain(
      ".flowdaw",
    );
  });

  it("dispatches project export and recent-project actions", () => {
    act(() => root.render(<FileMenu />));
    act(() => container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')?.click());
    const items = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    const exportItem = items.find((item) => item.textContent.includes("프로젝트 내보내기"));
    act(() => exportItem?.click());
    expect(session.saveProjectFile).toHaveBeenCalledWith("export");

    act(() => container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')?.click());
    const recentItem = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (item) => item.textContent.includes("최근 수업"),
    );
    act(() => recentItem?.click());
    expect(session.openRecentProject).toHaveBeenCalledWith("recent-1");
  });

  it("supports arrow-key menu navigation and Escape focus restoration", () => {
    act(() => root.render(<FileMenu />));
    const trigger = container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]');
    act(() => trigger?.click());
    const menu = container.querySelector<HTMLElement>('[role="menu"]');
    const first = container.querySelector<HTMLButtonElement>('[role="menuitem"]');
    expect(document.activeElement).toBe(first);

    act(() =>
      menu?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    );
    expect(document.activeElement).not.toBe(first);
    act(() => menu?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
