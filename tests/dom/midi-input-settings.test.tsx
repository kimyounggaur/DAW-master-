import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const midiActions = vi.hoisted(() => ({
  enableComputerKeyboard: vi.fn(),
  setMidiChannelFilter: vi.fn(),
  setMidiInputDevice: vi.fn(),
  setMidiVelocityCurve: vi.fn(),
}));

vi.mock("@/audio/midi", () => midiActions);

import { DEFAULT_MIDI_PREFERENCES, useMidiStore } from "@/state/midiStore";
import { MidiInputSettings } from "@/ui/recording/MidiInputSettings";

describe("MIDI input settings", () => {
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
    Object.values(midiActions).forEach((mock) => mock.mockReset());
    useMidiStore.setState({
      ...DEFAULT_MIDI_PREFERENCES,
      capability: "unknown",
      accessStatus: "idle",
      inputs: [],
      errorMessage: null,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("explains unsupported Web MIDI while leaving the A-L keyboard toggle enabled", () => {
    useMidiStore.setState({ capability: "unsupported", accessStatus: "unsupported" });
    act(() => root.render(<MidiInputSettings />));

    expect(container.querySelector('[role="status"]')?.textContent).toContain("Safari");
    expect(container.querySelector<HTMLSelectElement>("#midi-input-device")?.disabled).toBe(true);
    const keyboard = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(keyboard?.disabled).toBe(false);
    act(() => keyboard?.click());
    expect(midiActions.enableComputerKeyboard).toHaveBeenCalledWith(true);
  });

  it("renders devices and forwards device, channel, and velocity selections", () => {
    useMidiStore.setState({
      capability: "supported",
      accessStatus: "ready",
      inputs: [
        {
          id: "keyboard-1",
          name: "KeyLab",
          manufacturer: "Arturia",
          state: "connected",
        },
      ],
    });
    act(() => root.render(<MidiInputSettings />));
    expect(container.textContent).toContain("MIDI 입력 장치 1개");
    expect(container.textContent).toContain("Arturia KeyLab");

    const device = container.querySelector<HTMLSelectElement>("#midi-input-device");
    const channel = container.querySelector<HTMLSelectElement>("#midi-channel-filter");
    act(() => {
      if (device) {
        device.value = "keyboard-1";
        device.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (channel) {
        channel.value = "12";
        channel.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    expect(midiActions.setMidiInputDevice).toHaveBeenCalledWith("keyboard-1");
    expect(midiActions.setMidiChannelFilter).toHaveBeenCalledWith(12);

    const hard = container.querySelector<HTMLInputElement>('input[value="hard"]');
    act(() => hard?.click());
    expect(midiActions.setMidiVelocityCurve).toHaveBeenCalledWith("hard");
  });
});
