export type AutomationCurve = "linear" | "hold" | "ease";

export interface AutomationPoint {
  beat: number;
  value: number;
  curve: AutomationCurve;
}

export type AutomationTarget =
  | {
      kind: "trackVolume" | "trackPan" | "trackSend";
      trackId: string;
      sendIndex?: number;
    }
  | {
      kind: "deviceParam";
      trackId: string;
      deviceId: string;
      paramId: string;
    };

export interface AutomationLane {
  id: string;
  target: AutomationTarget;
  points: AutomationPoint[];
}

export function automationTargetKey(target: Readonly<AutomationTarget>): string {
  if (target.kind === "deviceParam") {
    return `${target.kind}:${target.trackId}:${target.deviceId}:${target.paramId}`;
  }
  return `${target.kind}:${target.trackId}:${target.sendIndex ?? ""}`;
}

export function automationTargetsEqual(
  left: Readonly<AutomationTarget>,
  right: Readonly<AutomationTarget>,
): boolean {
  return automationTargetKey(left) === automationTargetKey(right);
}

export function normalizeAutomationPoint(point: Readonly<AutomationPoint>): AutomationPoint | null {
  if (!Number.isFinite(point.beat) || !Number.isFinite(point.value)) return null;
  if (point.curve !== "linear" && point.curve !== "hold" && point.curve !== "ease") {
    return null;
  }
  return {
    beat: Math.max(0, point.beat),
    value: point.value,
    curve: point.curve,
  };
}

/** Sort by beat and keep the last point at each beat. */
export function normalizeAutomationPoints(points: readonly AutomationPoint[]): AutomationPoint[] {
  const byBeat = new Map<number, AutomationPoint>();
  for (const point of points) {
    const normalized = normalizeAutomationPoint(point);
    if (normalized) byBeat.set(normalized.beat, normalized);
  }
  return [...byBeat.values()].sort((a, b) => a.beat - b.beat);
}
