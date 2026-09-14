import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const audio = vi.hoisted(() => ({
  setBackgroundAudioPolicy: vi.fn(),
  startAudioFromGesture: vi.fn(async (): Promise<void> => undefined),
}));

vi.mock("@/audio/mobileAudioLifecycle", () => audio);

import { useAudioSessionStore } from "@/state/audioSessionStore";
import { AudioStartOverlay } from "@/ui/common/AudioStartOverlay";

describe("AudioStartOverlay", () => {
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
    audio.setBackgroundAudioPolicy.mockReset();
    audio.startAudioFromGesture.mockReset().mockResolvedValue(undefined);
    useAudioSessionStore.setState({
      needsGesture: true,
      interrupted: false,
      gestureReason: "initial",
      availabilityRevision: 1,
      backgroundPolicy: "pause",
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("requires an explicit click, focuses the action, and explains the iOS silent switch", async () => {
    const previous = document.createElement("button");
    document.body.append(previous);
    previous.focus();
    act(() => root.render(<AudioStartOverlay />));

    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    const startButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "오디오 시작",
    );
    expect(audio.startAudioFromGesture).not.toHaveBeenCalled();
    expect(container.textContent).toContain("무음 스위치");
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(dialog?.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);
    expect(document.activeElement).toBe(startButton);

    await act(async () => {
      startButton?.click();
      await Promise.resolve();
    });
    expect(audio.startAudioFromGesture).toHaveBeenCalledOnce();

    act(() => useAudioSessionStore.getState().setGestureReason(null));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(previous);
    previous.remove();
  });

  it("surfaces activation failures and exposes both background policies", async () => {
    audio.startAudioFromGesture.mockRejectedValueOnce(new Error("resume denied"));
    act(() => root.render(<AudioStartOverlay />));

    const pause = container.querySelector<HTMLInputElement>('input[value="pause"]');
    const keepPlaying = container.querySelector<HTMLInputElement>('input[value="continue"]');
    expect(pause?.checked).toBe(true);
    expect(keepPlaying?.checked).toBe(false);
    act(() => keepPlaying?.click());
    expect(audio.setBackgroundAudioPolicy).toHaveBeenCalledWith("continue");

    const startButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "오디오 시작",
    );
    await act(async () => {
      startButton?.click();
      await Promise.resolve();
    });

    const error = container.querySelector<HTMLElement>('[role="alert"]');
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(error?.textContent).toContain("resume denied");
    expect(dialog?.getAttribute("aria-describedby")).toContain(error?.id);
    expect(dialog?.getAttribute("aria-busy")).toBe("false");
    expect(startButton?.disabled).toBe(false);
  });

  it("announces interruption recovery separately from first-time activation", () => {
    useAudioSessionStore.setState({
      needsGesture: true,
      interrupted: true,
      gestureReason: "session",
    });
    act(() => root.render(<AudioStartOverlay />));

    expect(container.querySelector("h2")?.textContent).toBe("오디오가 중단되었습니다");
    expect(container.textContent).toContain("오디오 연결을 복구");
  });

  it("coalesces repeated clicks while activation is pending", async () => {
    let finish: () => void = () => undefined;
    audio.startAudioFromGesture.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    act(() => root.render(<AudioStartOverlay />));
    const startButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "오디오 시작",
    );

    act(() => {
      startButton?.click();
      startButton?.click();
    });
    expect(audio.startAudioFromGesture).toHaveBeenCalledOnce();
    expect(startButton?.disabled).toBe(true);
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(startButton?.disabled).toBe(false);
  });

  it("renders nothing when the singleton context does not need a gesture", () => {
    useAudioSessionStore.setState({
      needsGesture: false,
      interrupted: false,
      gestureReason: null,
    });
    act(() => root.render(<AudioStartOverlay />));
    expect(container.childElementCount).toBe(0);
  });
});
