import { describe, expect, it } from "vitest";
import { applyVelocityCurve, channelMatchesFilter, parseMidiNoteMessage } from "@/audio/midi";

describe("MIDI message parsing", () => {
  it("parses note channels and treats Note On velocity zero as Note Off", () => {
    expect(parseMidiNoteMessage([0x92, 64, 100])).toEqual({
      kind: "noteOn",
      channel: 3,
      pitch: 64,
      velocity: 100 / 127,
    });
    expect(parseMidiNoteMessage([0x92, 64, 0])).toEqual({
      kind: "noteOff",
      channel: 3,
      pitch: 64,
      velocity: 0,
    });
    expect(parseMidiNoteMessage([0x81, 48, 12])?.kind).toBe("noteOff");
  });

  it("rejects non-note and malformed messages", () => {
    expect(parseMidiNoteMessage([0xb0, 123, 0])).toBeNull();
    expect(parseMidiNoteMessage([0x90, 128, 100])).toBeNull();
    expect(parseMidiNoteMessage([0x90, 60])).toBeNull();
  });

  it("filters channels and applies all three velocity curves", () => {
    expect(channelMatchesFilter(7, "all")).toBe(true);
    expect(channelMatchesFilter(7, 7)).toBe(true);
    expect(channelMatchesFilter(7, 8)).toBe(false);

    expect(applyVelocityCurve(0.25, "soft")).toBeCloseTo(0.5);
    expect(applyVelocityCurve(0.25, "linear")).toBe(0.25);
    expect(applyVelocityCurve(0.25, "hard")).toBeCloseTo(0.0625);
    expect(applyVelocityCurve(2, "linear")).toBe(1);
  });
});
