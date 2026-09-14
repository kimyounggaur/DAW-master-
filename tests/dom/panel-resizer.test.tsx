import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PanelResizeHandle } from "@/ui/responsive/PanelResizeHandle";

function dispatchPointer(target: HTMLElement, type: string, clientX: number): void {
  const event = new PointerEvent(type, {
    bubbles: true,
    button: 0,
    cancelable: true,
    clientX,
  });
  Object.defineProperty(event, "pointerId", { value: 7 });
  target.dispatchEvent(event);
}

describe("PanelResizeHandle", () => {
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
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("captures a pointer, resizes continuously, and commits once on release", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    act(() =>
      root.render(
        <PanelResizeHandle
          axis="x"
          direction={1}
          value={200}
          min={180}
          max={420}
          label="왼쪽 너비"
          onChange={onChange}
          onCommit={onCommit}
        />,
      ),
    );
    const handle = container.querySelector<HTMLElement>('[role="separator"]');
    expect(handle).not.toBeNull();
    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    Object.defineProperties(handle!, {
      setPointerCapture: { value: setPointerCapture },
      hasPointerCapture: { value: () => true },
      releasePointerCapture: { value: releasePointerCapture },
    });

    act(() => dispatchPointer(handle!, "pointerdown", 100));
    act(() => dispatchPointer(handle!, "pointermove", 145));
    act(() => dispatchPointer(handle!, "pointerup", 150));

    expect(setPointerCapture).toHaveBeenCalledWith(7);
    expect(onChange).toHaveBeenLastCalledWith(250);
    expect(onCommit).toHaveBeenCalledOnce();
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
  });

  it("supports bounded keyboard resizing in the visual panel direction", () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    act(() =>
      root.render(
        <PanelResizeHandle
          axis="x"
          direction={-1}
          value={300}
          min={240}
          max={520}
          label="오른쪽 너비"
          onChange={onChange}
          onCommit={onCommit}
        />,
      ),
    );
    const handle = container.querySelector<HTMLElement>('[role="separator"]');
    act(() =>
      handle?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })),
    );
    expect(onChange).toHaveBeenLastCalledWith(308);
    act(() => handle?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
    expect(onChange).toHaveBeenLastCalledWith(240);
    expect(onCommit).toHaveBeenCalledTimes(2);
  });
});
