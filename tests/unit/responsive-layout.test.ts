import { describe, expect, it } from "vitest";
import { getLayoutMode } from "@/ui/responsive/layoutMode";
import {
  DEFAULT_LAYOUT_PREFERENCES,
  LAYOUT_PREFERENCES_KEY,
  clampPanelSize,
  persistLayoutPreferences,
  readLayoutPreferences,
} from "@/ui/responsive/layoutPreferences";

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    getItem: (key: string) => (key === LAYOUT_PREFERENCES_KEY ? value : null),
    setItem: (key: string, next: string) => {
      if (key === LAYOUT_PREFERENCES_KEY) value = next;
    },
  };
}

describe("responsive layout", () => {
  it("uses exact compact, medium, and expanded breakpoints", () => {
    expect(getLayoutMode(375)).toBe("compact");
    expect(getLayoutMode(767)).toBe("compact");
    expect(getLayoutMode(768)).toBe("medium");
    expect(getLayoutMode(1279)).toBe("medium");
    expect(getLayoutMode(1280)).toBe("expanded");
  });

  it("round-trips bounded panel sizes through versioned storage", () => {
    const storage = memoryStorage();
    persistLayoutPreferences(
      { leftPanelWidth: 310, rightPanelWidth: 410, bottomPanelHeight: 275 },
      storage,
    );
    expect(readLayoutPreferences(storage)).toEqual({
      leftPanelWidth: 310,
      rightPanelWidth: 410,
      bottomPanelHeight: 275,
    });
  });

  it("recovers defaults and clamps invalid persisted values", () => {
    const storage = memoryStorage(
      JSON.stringify({ leftPanelWidth: -20, rightPanelWidth: 9_000, bottomPanelHeight: "bad" }),
    );
    expect(readLayoutPreferences(storage)).toEqual({
      leftPanelWidth: 180,
      rightPanelWidth: 520,
      bottomPanelHeight: DEFAULT_LAYOUT_PREFERENCES.bottomPanelHeight,
    });
    expect(clampPanelSize("left", Number.NaN)).toBe(DEFAULT_LAYOUT_PREFERENCES.leftPanelWidth);
  });
});
