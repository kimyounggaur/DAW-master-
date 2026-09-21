import type { MidiChannelFilter, MidiVelocityCurve } from "@/state/midiStore";

export interface MidiNoteMessage {
  kind: "noteOn" | "noteOff";
  channel: number;
  pitch: number;
  velocity: number;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/** Parse channel Note On/Off messages, treating Note On velocity zero as Note Off. */
export function parseMidiNoteMessage(data: ArrayLike<number>): MidiNoteMessage | null {
  if (data.length < 3) return null;
  const status = data[0] ?? 0;
  const command = status & 0xf0;
  if (command !== 0x80 && command !== 0x90) return null;

  const pitch = data[1] ?? -1;
  const rawVelocity = data[2] ?? -1;
  if (
    !Number.isInteger(pitch) ||
    pitch < 0 ||
    pitch > 127 ||
    !Number.isInteger(rawVelocity) ||
    rawVelocity < 0 ||
    rawVelocity > 127
  ) {
    return null;
  }

  return {
    kind: command === 0x80 || rawVelocity === 0 ? "noteOff" : "noteOn",
    channel: (status & 0x0f) + 1,
    pitch,
    velocity: rawVelocity / 127,
  };
}

export function channelMatchesFilter(channel: number, filter: MidiChannelFilter): boolean {
  return filter === "all" || channel === filter;
}

/**
 * Soft makes quiet playing easier to hear; hard preserves extra headroom until
 * the upper part of the physical velocity range.
 */
export function applyVelocityCurve(velocity: number, curve: MidiVelocityCurve): number {
  const normalized = clampUnit(velocity);
  if (curve === "soft") return Math.sqrt(normalized);
  if (curve === "hard") return normalized * normalized;
  return normalized;
}
