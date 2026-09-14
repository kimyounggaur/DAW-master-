import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "@/state/uiStore";
import { LAYOUT_PREFERENCES_KEY, readLayoutPreferences } from "@/ui/responsive/layoutPreferences";
import { useResponsiveLayout } from "@/ui/responsive/useResponsiveLayout";

function LayoutProbe() {
  const mode = useResponsiveLayout();
  return <output>{mode}</output>;
}

describe("useResponsiveLayout", () => {
  let container: HTMLDivElement;
  let root: Root;
  let originalWidth: number;
  let originalPreferences: string | null;
  let originalLeftWidth: number;
  let originalRightWidth: number;
  let originalBottomHeight: number;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      value: true,
    });
    originalWidth = window.innerWidth;
    originalPreferences = window.localStorage.getItem(LAYOUT_PREFERENCES_KEY);
    const layoutState = useUiStore.getState();
    originalLeftWidth = layoutState.leftPanelWidth;
    originalRightWidth = layoutState.rightPanelWidth;
    originalBottomHeight = layoutState.bottomPanelHeight;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    if (originalPreferences === null) window.localStorage.removeItem(LAYOUT_PREFERENCES_KEY);
    else window.localStorage.setItem(LAYOUT_PREFERENCES_KEY, originalPreferences);
    useUiStore.setState({
      leftPanelWidth: originalLeftWidth,
      rightPanelWidth: originalRightWidth,
      bottomPanelHeight: originalBottomHeight,
    });
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("keeps the responsive store synchronized with viewport changes", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
    act(() => root.render(<LayoutProbe />));
    expect(container.textContent).toBe("compact");
    expect(useUiStore.getState().layoutMode).toBe("compact");

    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    act(() => window.dispatchEvent(new Event("resize")));
    expect(container.textContent).toBe("medium");
    expect(useUiStore.getState().layoutMode).toBe("medium");

    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1400 });
    act(() => window.dispatchEvent(new Event("resize")));
    expect(container.textContent).toBe("expanded");
    expect(useUiStore.getState().layoutMode).toBe("expanded");
  });

  it("persists the latest clamped panel dimensions on resize commit", () => {
    window.localStorage.removeItem(LAYOUT_PREFERENCES_KEY);
    useUiStore.getState().setPanelSize("left", 333);
    useUiStore.getState().setPanelSize("right", 999);
    useUiStore.getState().setPanelSize("bottom", 222);
    useUiStore.getState().persistPanelSizes();

    expect(readLayoutPreferences()).toEqual({
      leftPanelWidth: 333,
      rightPanelWidth: 520,
      bottomPanelHeight: 222,
    });
  });
});
