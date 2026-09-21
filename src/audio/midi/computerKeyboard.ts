export const COMPUTER_KEYBOARD_INPUT_ID = "computer-keyboard";
export const COMPUTER_KEYBOARD_CHANNEL = 1;
export const COMPUTER_KEYBOARD_VELOCITY = 0.8;

export const COMPUTER_KEYBOARD_PITCHES: Readonly<Record<string, number>> = Object.freeze({
  KeyA: 60,
  KeyS: 62,
  KeyD: 64,
  KeyF: 65,
  KeyG: 67,
  KeyH: 69,
  KeyJ: 71,
  KeyK: 72,
  KeyL: 74,
});

const KEY_FALLBACK_CODES: Readonly<Record<string, string>> = Object.freeze({
  a: "KeyA",
  s: "KeyS",
  d: "KeyD",
  f: "KeyF",
  g: "KeyG",
  h: "KeyH",
  j: "KeyJ",
  k: "KeyK",
  l: "KeyL",
});

export function computerKeyboardPitch(code: string, key = ""): number | null {
  const normalizedCode = code || KEY_FALLBACK_CODES[key.toLowerCase()] || "";
  return COMPUTER_KEYBOARD_PITCHES[normalizedCode] ?? null;
}

export function hasCommandModifier(
  event: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
): boolean {
  return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (typeof Element === "undefined") return false;
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']")) {
    return true;
  }
  return target instanceof HTMLElement && target.isContentEditable;
}

export function shouldHandleComputerKeyDown(
  event: Pick<
    KeyboardEvent,
    "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "repeat" | "target" | "code" | "key"
  >,
): boolean {
  return (
    !event.repeat &&
    !hasCommandModifier(event) &&
    !isEditableKeyboardTarget(event.target) &&
    computerKeyboardPitch(event.code, event.key) !== null
  );
}
