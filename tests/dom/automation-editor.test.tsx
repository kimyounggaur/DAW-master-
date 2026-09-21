import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomationEditor } from "@/ui/automation/AutomationEditor";
import { TrackHeaders } from "@/ui/timeline/TrackHeaders";
import { seek } from "@/audio/positionBus";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { resetRecordingRuntime, useRecordingStore } from "@/state/recordingStore";
import { makeProject } from "../helpers/makeProject";

describe("automation editor", () => {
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
    resetRecordingRuntime();
    useHistoryStore.getState().clear();
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    useProjectStore.getState().loadProject(makeProject());
    useUiStore.setState({
      selectedTrackId: "track-1",
      selectedAutomationLaneId: null,
      selectedAutomationPointBeat: null,
      expandedAutomationLaneIds: new Set(),
      layoutMode: "expanded",
      compactView: "launcher",
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("adds a folded lane and exposes a non-color-only automated state", () => {
    act(() => root.render(<AutomationEditor />));
    const select = container.querySelector<HTMLSelectElement>(
      '[aria-label="오토메이션 대상 추가"]',
    );
    if (!select) throw new Error("target selector missing");
    act(() => {
      select.value = "0";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const lane = useProjectStore.getState().project.automation[0];
    expect(lane?.target).toEqual({ kind: "trackVolume", trackId: "track-1" });
    expect(useUiStore.getState().expandedAutomationLaneIds.has(lane!.id)).toBe(true);
    expect(container.textContent).toContain("오토메이션 중");
    expect(container.querySelector('[aria-label*="오토메이션 그래프"]')).not.toBeNull();
  });

  it("changes curves and deletes a selected point from the keyboard", () => {
    const laneId = useProjectStore
      .getState()
      .addAutomationLane({ kind: "trackVolume", trackId: "track-1" }, [
        { beat: 1, value: -6, curve: "linear" },
      ])!;
    useUiStore.setState({ selectedAutomationLaneId: laneId, selectedAutomationPointBeat: 1 });
    act(() => root.render(<AutomationEditor />));
    const curve =
      container.querySelector<HTMLSelectElement>(".curveSelect select") ??
      container.querySelectorAll("select")[1];
    if (!curve) throw new Error("curve selector missing");
    act(() => {
      curve.value = "ease";
      curve.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(useProjectStore.getState().project.automation[0]?.points[0]?.curve).toBe("ease");
    const point = container.querySelector<HTMLButtonElement>('[aria-label*="1.00박"]');
    act(() => point?.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })));
    expect(useProjectStore.getState().project.automation[0]?.points).toEqual([]);
    expect(useUiStore.getState().selectedAutomationPointBeat).toBeNull();
    expect(container.querySelector(".curveSelect select")).toBeNull();
  });

  it("adjusts a point value with fine and Shift-coarse keyboard steps", () => {
    const laneId = useProjectStore
      .getState()
      .addAutomationLane({ kind: "trackVolume", trackId: "track-1" }, [
        { beat: 1, value: -6, curve: "linear" },
      ])!;
    useUiStore.setState({ selectedAutomationLaneId: laneId, selectedAutomationPointBeat: 1 });
    act(() => root.render(<AutomationEditor />));
    const point = container.querySelector<HTMLButtonElement>('[aria-label^="1.00박"]');
    if (!point) throw new Error("automation point button missing");

    act(() => point.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
    expect(useProjectStore.getState().project.automation[0]?.points[0]?.value).toBeCloseTo(-5.28);
    const adjustedPoint = container.querySelector<HTMLButtonElement>('[aria-label^="1.00박"]');
    if (!adjustedPoint) throw new Error("adjusted automation point button missing");
    expect(adjustedPoint.getAttribute("aria-valuetext")).toBe("값 -5.28");

    act(() =>
      adjustedPoint.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true }),
      ),
    );
    expect(useProjectStore.getState().project.automation[0]?.points[0]?.value).toBeCloseTo(-12.48);
    expect(point?.getAttribute("aria-label")).toContain("Shift 키를 누르면 10%씩");
    expect(container.querySelector('svg[role="group"]')).not.toBeNull();
  });

  it("starts device automation from the parameter default instead of its minimum", () => {
    useProjectStore.getState().loadProject(
      makeProject({
        tracks: [
          {
            id: "track-1",
            type: "instrument",
            devices: [{ id: "eq", kind: "eq3", bypass: false, params: {} }],
          },
        ],
      }),
    );
    act(() => root.render(<AutomationEditor />));
    const select = container.querySelector<HTMLSelectElement>(
      '[aria-label="오토메이션 대상 추가"]',
    );
    const option = [...(select?.options ?? [])].find((candidate) =>
      candidate.textContent?.includes("Low Freq"),
    );
    if (!select || !option) throw new Error("device automation option missing");

    act(() => {
      select.value = option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(useProjectStore.getState().project.automation[0]?.points[0]?.value).toBe(80);
  });

  it("adds a keyboard-accessible point at the current play position", () => {
    const laneId = useProjectStore
      .getState()
      .addAutomationLane({ kind: "trackVolume", trackId: "track-1" }, [
        { beat: 0, value: -6, curve: "linear" },
      ])!;
    useUiStore.setState({ selectedAutomationLaneId: laneId });
    seek(2.5);
    act(() => root.render(<AutomationEditor />));

    const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === "현재 재생 위치에 포인트 추가",
    );
    if (!button) throw new Error("play-position point button missing");
    act(() => button.click());

    expect(useProjectStore.getState().project.automation[0]?.points).toContainEqual({
      beat: 2.5,
      value: -6,
      curve: "linear",
    });
    expect(useUiStore.getState().selectedAutomationPointBeat).toBe(2.5);
    seek(0);
  });

  it("opens automation editing in the compact editor view from a track lane", () => {
    const laneId = useProjectStore
      .getState()
      .addAutomationLane({ kind: "trackVolume", trackId: "track-1" }, [
        { beat: 0, value: -6, curve: "linear" },
      ])!;
    useUiStore.setState({
      expandedAutomationLaneIds: new Set([laneId]),
      layoutMode: "compact",
      compactView: "timeline",
    });
    act(() => root.render(<TrackHeaders />));

    const edit = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === "편집",
    );
    if (!edit) throw new Error("automation edit button missing");
    act(() => edit.click());

    expect(useUiStore.getState().bottomTab).toBe("automation");
    expect(useUiStore.getState().compactView).toBe("editor");
  });

  it("keeps an automated header fader locked until manual control is confirmed once", () => {
    useProjectStore
      .getState()
      .addAutomationLane({ kind: "trackVolume", trackId: "track-1" }, [
        { beat: 0, value: -6, curve: "linear" },
      ]);
    act(() => root.render(<TrackHeaders />));
    const fader = container.querySelector<HTMLInputElement>('input[type="range"]');
    const manual = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.getAttribute("aria-label")?.includes("수동으로 바꾸시겠습니까"),
    );

    expect(fader?.disabled).toBe(true);
    expect(manual).toBeDefined();
    act(() => manual?.click());
    expect(confirm).toHaveBeenCalledOnce();
    expect(useProjectStore.getState().project.automation).toEqual([]);
    expect(fader?.disabled).toBe(false);
  });

  it("locks the track-header record-arm control while audio recording is active", () => {
    useProjectStore
      .getState()
      .loadProject(
        makeProject({ tracks: [{ id: "track-1", type: "audio", mixer: { armed: true } }] }),
      );
    act(() => useRecordingStore.setState({ phase: "countIn" }));
    act(() => root.render(<TrackHeaders />));
    const arm = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="audio 1 녹음 대기"]',
    );

    expect(arm?.disabled).toBe(true);
    expect(arm?.getAttribute("aria-label")).toContain("변경할 수 없습니다");
    act(() => arm?.click());
    expect(useProjectStore.getState().project.tracks[0]?.mixer.armed).toBe(true);
  });
});
