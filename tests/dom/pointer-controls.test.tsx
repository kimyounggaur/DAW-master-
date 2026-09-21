import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Param } from "@/audio/devices/types";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { Knob } from "@/ui/common/Knob";
import { StepSequencer } from "@/ui/stepSequencer/StepSequencer";
import { makeProject } from "../helpers/makeProject";

describe("pointer controls", () => {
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
    useHistoryStore.getState().clear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("exposes knobs as keyboard-adjustable sliders", () => {
    const onChange = vi.fn();
    const param: Param = {
      id: "mix",
      label: "Mix",
      min: 0,
      max: 1,
      default: 0.25,
      scale: "linear",
    };
    act(() => root.render(<Knob param={param} value={0.5} onChange={onChange} />));
    const slider = container.querySelector<HTMLElement>('[role="slider"]');
    expect(slider?.getAttribute("aria-valuenow")).toBe("0.5");

    act(() =>
      slider?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })),
    );
    expect(onChange).toHaveBeenLastCalledWith(0.51);
    act(() =>
      slider?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(onChange).toHaveBeenLastCalledWith(0.25);
  });

  it("resets a knob with a nearby touch double-tap", () => {
    const onChange = vi.fn();
    const param: Param = {
      id: "mix",
      label: "Mix",
      min: 0,
      max: 1,
      default: 0.25,
      scale: "linear",
    };
    act(() => root.render(<Knob param={param} value={0.7} onChange={onChange} />));
    const slider = container.querySelector<HTMLElement>('[role="slider"]');
    if (!slider) throw new Error("Knob slider was not rendered");

    act(() => {
      slider.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          pointerType: "touch",
          clientX: 20,
          clientY: 20,
        }),
      );
      slider.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          pointerType: "touch",
          clientX: 20,
          clientY: 20,
        }),
      );
      slider.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 2,
          pointerType: "touch",
          clientX: 21,
          clientY: 20,
        }),
      );
      slider.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          pointerId: 2,
          pointerType: "touch",
          clientX: 21,
          clientY: 20,
        }),
      );
    });

    expect(onChange).toHaveBeenLastCalledWith(0.25);
  });

  it("locks an automated knob behind one explicit manual-control action", () => {
    const onChange = vi.fn();
    const onRequestManualControl = vi.fn();
    const param: Param = {
      id: "mix",
      label: "Mix",
      min: 0,
      max: 1,
      default: 0.25,
      scale: "linear",
    };
    act(() =>
      root.render(
        <Knob
          param={param}
          value={0.5}
          onChange={onChange}
          automated
          onRequestManualControl={onRequestManualControl}
        />,
      ),
    );
    const slider = container.querySelector<HTMLElement>('[role="slider"]');
    const switchButton = container.querySelector<HTMLButtonElement>("button");

    expect(slider?.getAttribute("aria-disabled")).toBe("true");
    expect(slider?.tabIndex).toBe(-1);
    act(() =>
      slider?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })),
    );
    expect(onChange).not.toHaveBeenCalled();
    act(() => switchButton?.click());
    expect(onRequestManualControl).toHaveBeenCalledOnce();
  });

  it("renders native step buttons and keyboard velocity sliders", () => {
    useProjectStore.setState({ project: makeProject({ clipType: "pattern" }) });
    act(() => root.render(<StepSequencer clipId="track-1-clip-1" />));
    const cells = container.querySelectorAll<HTMLButtonElement>('[role="gridcell"]');
    expect(cells).toHaveLength(128);
    expect(cells[0]?.getAttribute("aria-pressed")).toBe("false");

    act(() => cells[0]?.click());
    const clip = useProjectStore.getState().project.clips["track-1-clip-1"];
    expect(clip?.type === "pattern" ? clip.steps[0]?.[0]?.on : false).toBe(true);

    const velocity = container.querySelector<HTMLElement>('[aria-label="1행 1번 스텝 벨로시티"]');
    act(() =>
      velocity?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })),
    );
    const updated = useProjectStore.getState().project.clips["track-1-clip-1"];
    expect(updated?.type === "pattern" ? updated.steps[0]?.[0]?.velocity : 0).toBeCloseTo(0.85);
  });
});
