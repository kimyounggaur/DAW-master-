import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MidiInputController,
  shouldHandleComputerKeyDown,
  type MidiInputRuntime,
  type RecordedMidiTrack,
} from "@/audio/midi";
import { DEFAULT_MIDI_PREFERENCES, useMidiStore } from "@/state/midiStore";

function makeRuntime(noteOn: ReturnType<typeof vi.fn>, noteOff: ReturnType<typeof vi.fn>) {
  const runtime: MidiInputRuntime = {
    isSupported: () => false,
    requestAccess: async () => {
      throw new Error("unsupported");
    },
    ensureAudio: async () => undefined,
    contextTime: () => 2,
    performanceNow: () => performance.now(),
    performanceTimeOrigin: () => performance.timeOrigin,
    positionBeat: () => 4,
    bpm: () => 120,
    armedInstrumentTrackIds: () => ["track-1"],
    noteOn,
    noteOff,
    createMidiClip: (_capture: Readonly<RecordedMidiTrack>) => null,
    recordingActive: () => false,
    subscribeRecording: () => () => undefined,
    windowTarget: window,
    documentTarget: document,
  };
  return runtime;
}

async function flushAudioStart(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("computer keyboard MIDI lifecycle", () => {
  let controller: MidiInputController | null = null;

  beforeEach(() => {
    useMidiStore.setState({
      ...DEFAULT_MIDI_PREFERENCES,
      computerKeyboardEnabled: true,
      channelFilter: 16,
      capability: "unknown",
      accessStatus: "idle",
      inputs: [],
      errorMessage: null,
    });
  });

  afterEach(() => {
    controller?.dispose();
    controller = null;
    document.body.replaceChildren();
  });

  it("plays mapped keys, ignores repeats/modifiers/editable targets, and releases on keyup", async () => {
    const noteOn = vi.fn(() => true);
    const noteOff = vi.fn();
    controller = new MidiInputController(makeRuntime(noteOn, noteOff));
    controller.start();

    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA", key: "a", bubbles: true }));
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyA",
        key: "a",
        repeat: true,
        bubbles: true,
      }),
    );
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        code: "KeyS",
        key: "s",
        ctrlKey: true,
        bubbles: true,
      }),
    );
    const input = document.createElement("input");
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyD", key: "d", bubbles: true }));
    await flushAudioStart();
    expect(noteOn).toHaveBeenCalledOnce();
    expect(noteOn).toHaveBeenCalledWith("track-1", 60, 0.8, 2);

    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyA", key: "a", bubbles: true }));
    expect(noteOff).toHaveBeenCalledWith("track-1", 60, 2);
    expect(
      shouldHandleComputerKeyDown({
        code: "KeyA",
        key: "a",
        repeat: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: input,
      }),
    ).toBe(false);
  });

  it("releases held computer notes on blur and when the preference is disabled", async () => {
    const noteOn = vi.fn(() => true);
    const noteOff = vi.fn();
    controller = new MidiInputController(makeRuntime(noteOn, noteOff));
    controller.start();
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyS", key: "s", bubbles: true }));
    await flushAudioStart();
    window.dispatchEvent(new Event("blur"));
    expect(noteOff).toHaveBeenCalledWith("track-1", 62, 2);

    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyD", key: "d", bubbles: true }));
    await flushAudioStart();
    useMidiStore.getState().setComputerKeyboardEnabled(false);
    expect(noteOff).toHaveBeenCalledWith("track-1", 64, 2);
  });

  it("releases held notes when the document becomes hidden", async () => {
    const noteOn = vi.fn(() => true);
    const noteOff = vi.fn();
    controller = new MidiInputController(makeRuntime(noteOn, noteOff));
    controller.start();
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyF", key: "f", bubbles: true }));
    await flushAudioStart();

    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(noteOff).toHaveBeenCalledWith("track-1", 65, 2);
    if (visibilityDescriptor) {
      Object.defineProperty(document, "visibilityState", visibilityDescriptor);
    } else {
      Reflect.deleteProperty(document, "visibilityState");
    }
  });
});
