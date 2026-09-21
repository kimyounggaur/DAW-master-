import { describe, expect, it } from "vitest";
import {
  COMPUTER_KEYBOARD_PITCHES,
  computerKeyboardPitch,
  shouldHandleComputerKeyDown,
} from "@/audio/midi";

function keyEvent(
  patch: Partial<Parameters<typeof shouldHandleComputerKeyDown>[0]> = {},
): Parameters<typeof shouldHandleComputerKeyDown>[0] {
  return {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    target: null,
    code: "KeyA",
    key: "a",
    ...patch,
  };
}

describe("A-L computer keyboard", () => {
  it("maps A S D F G H J K L onto white notes from C4", () => {
    expect(Object.values(COMPUTER_KEYBOARD_PITCHES)).toEqual([60, 62, 64, 65, 67, 69, 71, 72, 74]);
    expect(computerKeyboardPitch("KeyA")).toBe(60);
    expect(computerKeyboardPitch("", "L")).toBe(74);
    expect(computerKeyboardPitch("KeyZ")).toBeNull();
  });

  it("ignores repeats, modifiers, and unmapped keys", () => {
    expect(shouldHandleComputerKeyDown(keyEvent())).toBe(true);
    expect(shouldHandleComputerKeyDown(keyEvent({ repeat: true }))).toBe(false);
    expect(shouldHandleComputerKeyDown(keyEvent({ ctrlKey: true }))).toBe(false);
    expect(shouldHandleComputerKeyDown(keyEvent({ shiftKey: true }))).toBe(false);
    expect(shouldHandleComputerKeyDown(keyEvent({ code: "KeyZ", key: "z" }))).toBe(false);
  });
});
