import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MIDI_PREFERENCES,
  MIDI_PREFERENCES_STORAGE_KEY,
  persistMidiPreferences,
  readMidiPreferences,
} from "@/state/midiStore";

describe("MIDI preferences", () => {
  it("reads validated persisted preferences", () => {
    const storage = {
      getItem: vi.fn(() =>
        JSON.stringify({
          selectedInputId: "keyboard-1",
          channelFilter: 12,
          velocityCurve: "hard",
          computerKeyboardEnabled: true,
        }),
      ),
    };
    expect(readMidiPreferences(storage)).toEqual({
      selectedInputId: "keyboard-1",
      channelFilter: 12,
      velocityCurve: "hard",
      computerKeyboardEnabled: true,
    });
  });

  it("recovers defaults from invalid storage and persists under a versioned key", () => {
    expect(readMidiPreferences({ getItem: () => "{" })).toEqual(DEFAULT_MIDI_PREFERENCES);
    const setItem = vi.fn();
    persistMidiPreferences(DEFAULT_MIDI_PREFERENCES, { setItem });
    expect(setItem).toHaveBeenCalledWith(
      MIDI_PREFERENCES_STORAGE_KEY,
      JSON.stringify(DEFAULT_MIDI_PREFERENCES),
    );
  });
});
