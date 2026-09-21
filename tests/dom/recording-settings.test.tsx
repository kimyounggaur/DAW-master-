import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useRecordingStore } from "@/state/recordingStore";
import { RecordingSettings } from "@/ui/recording/RecordingSettings";

describe("RecordingSettings", () => {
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
    useRecordingStore.setState({
      phase: "idle",
      sessionId: null,
      trackId: null,
      error: null,
      discardedReason: null,
      capturedFrames: 0,
      capability: { supported: true, code: "supported", reason: null },
      preferences: {
        monitoring: false,
        manualLatencyMs: 0,
        countInBars: 1,
        forceMetronome: true,
      },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("makes risky monitoring opt-in and exposes latency/count-in/metronome controls", () => {
    act(() => root.render(<RecordingSettings />));
    const monitoring = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const latency = container.querySelector<HTMLInputElement>('input[type="number"]');
    const twoBars = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(
      (input) => input.parentElement?.textContent?.includes("2마디"),
    );
    expect(monitoring?.checked).toBe(false);
    expect(container.textContent).toContain("하울링");

    act(() => monitoring?.click());
    expect(useRecordingStore.getState().preferences.monitoring).toBe(true);
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!nativeSetter || !latency) throw new Error("number input setter is unavailable");
    act(() => {
      nativeSetter.call(latency, "37");
      latency.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(useRecordingStore.getState().preferences.manualLatencyMs).toBe(37);
    act(() => twoBars?.click());
    expect(useRecordingStore.getState().preferences.countInBars).toBe(2);
  });

  it("disables controls with an explicit unsupported reason", () => {
    useRecordingStore.setState({
      capability: {
        supported: false,
        code: "audio-worklet-unavailable",
        reason: "AudioWorklet을 사용할 수 없습니다.",
      },
    });
    act(() => root.render(<RecordingSettings />));

    expect(container.textContent).toContain("녹음 사용 불가");
    expect(container.textContent).toContain("AudioWorklet");
    expect(container.querySelector("fieldset")?.disabled).toBe(true);
    expect(container.querySelector("button")?.textContent).toBe("다시 확인");
  });

  it("announces count-in, finalizing, errors, and discarded takes", () => {
    act(() => root.render(<RecordingSettings />));
    act(() =>
      useRecordingStore.setState({
        phase: "countIn",
        discardedReason: "트랙이 해제되어 배치하지 않았습니다.",
      }),
    );
    expect(container.querySelector('[role="status"]')?.textContent).toContain("카운트인");
    expect(container.textContent).toContain("배치하지 않았습니다");

    act(() => useRecordingStore.setState({ phase: "finalizing" }));
    expect(container.querySelector('[role="status"]')?.textContent).toContain("저장 중");
    act(() => useRecordingStore.setState({ phase: "error", error: "권한 거부" }));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("권한 거부");
  });

  it("keeps the emergency monitoring switch live while timing preferences are locked", () => {
    useRecordingStore.setState({ phase: "recording" });
    act(() => root.render(<RecordingSettings />));

    const monitoring = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const latency = container.querySelector<HTMLInputElement>('input[type="number"]');
    const countIn = container.querySelector<HTMLInputElement>('input[type="radio"]');
    expect(monitoring?.disabled).toBe(false);
    expect(latency?.disabled).toBe(true);
    expect(countIn?.closest("fieldset")?.disabled).toBe(true);

    act(() => monitoring?.click());
    expect(useRecordingStore.getState().preferences.monitoring).toBe(true);
  });
});
