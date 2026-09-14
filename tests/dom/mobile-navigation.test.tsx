import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "@/state/uiStore";
import { MobileNavigation } from "@/ui/responsive/MobileNavigation";

describe("MobileNavigation", () => {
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
    useUiStore.setState({
      compactView: "launcher",
      mainView: "timeline",
      overlayPanel: null,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useUiStore.setState({
      compactView: "launcher",
      mainView: "timeline",
      overlayPanel: null,
    });
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("defaults to the touch-friendly launcher and switches single central views", () => {
    act(() => root.render(<MobileNavigation />));
    const launcher = [...container.querySelectorAll("button")].find((button) =>
      button.textContent.includes("런처"),
    );
    expect(launcher?.getAttribute("aria-pressed")).toBe("true");

    const editor = [...container.querySelectorAll("button")].find((button) =>
      button.textContent.includes("에디터"),
    );
    act(() => editor?.click());
    expect(useUiStore.getState().compactView).toBe("editor");

    const mixer = [...container.querySelectorAll("button")].find((button) =>
      button.textContent.includes("믹서"),
    );
    act(() => mixer?.click());
    expect(useUiStore.getState().compactView).toBe("mixer");
    expect(useUiStore.getState().mainView).toBe("mixer");
  });

  it("opens browser and inspector overlay sheets through accessible controls", () => {
    act(() => root.render(<MobileNavigation />));
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="브라우저 열기"]')?.click());
    expect(useUiStore.getState().overlayPanel).toBe("browser");
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="인스펙터 열기"]')?.click());
    expect(useUiStore.getState().overlayPanel).toBe("inspector");
  });
});
