import type { AutomationPoint } from "@/model/automation";

export function smoothstep(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

/** Evaluate normalized, beat-sorted points at an arbitrary transport position. */
export function evaluateAutomationAt(
  points: readonly AutomationPoint[],
  beat: number,
): number | undefined {
  const first = points[0];
  if (!first) return undefined;
  if (beat <= first.beat) return first.value;
  const last = points.at(-1)!;
  if (beat >= last.beat) return last.value;

  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index]!;
    const right = points[index + 1]!;
    if (beat > right.beat) continue;
    if (left.curve === "hold" || right.beat <= left.beat) return left.value;
    const progress = (beat - left.beat) / (right.beat - left.beat);
    const amount = left.curve === "ease" ? smoothstep(progress) : progress;
    return left.value + (right.value - left.value) * amount;
  }
  return last.value;
}
