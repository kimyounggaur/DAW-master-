import type { AutomationLane } from "@/model/automation";
import type { Project } from "@/model/project";
import { evaluateAutomationAt } from "./evaluate";
import type { AutomationParamBinding, AutomationTargetResolver } from "./targets";

const EASE_STEPS = 12;

function cancelAt(param: AudioParam, when: number): void {
  if (typeof param.cancelAndHoldAtTime === "function") param.cancelAndHoldAtTime(when);
  else param.cancelScheduledValues(when);
}

function scheduleLane(
  lane: Readonly<AutomationLane>,
  binding: Readonly<AutomationParamBinding>,
  fromBeat: number,
  toBeat: number,
  beatToTime: (beat: number) => number,
  cancelExisting: boolean,
): void {
  const { param, mapValue } = binding;
  const startValue = evaluateAutomationAt(lane.points, fromBeat);
  if (startValue === undefined) return;
  const startTime = beatToTime(fromBeat);
  if (cancelExisting) cancelAt(param, startTime);
  param.setValueAtTime(mapValue(startValue), startTime);

  for (let index = 0; index < lane.points.length - 1; index += 1) {
    const left = lane.points[index]!;
    const right = lane.points[index + 1]!;
    if (right.beat <= fromBeat || left.beat >= toBeat) continue;
    const segmentStart = Math.max(fromBeat, left.beat);
    const segmentEnd = Math.min(toBeat, right.beat);
    if (segmentEnd <= segmentStart) continue;
    if (segmentStart > fromBeat) {
      const value = evaluateAutomationAt(lane.points, segmentStart);
      if (value !== undefined) {
        // Keep the value before a delayed first point constant instead of
        // letting the following ramp leak backward to the window start.
        param.setValueAtTime(mapValue(value), beatToTime(segmentStart));
      }
    }
    if (left.curve === "hold") {
      if (right.beat <= toBeat) {
        param.setValueAtTime(mapValue(right.value), beatToTime(right.beat));
      }
      continue;
    }
    if (left.curve === "linear") {
      const value = evaluateAutomationAt(lane.points, segmentEnd);
      if (value !== undefined) {
        param.linearRampToValueAtTime(mapValue(value), beatToTime(segmentEnd));
      }
      continue;
    }
    for (let step = 1; step <= EASE_STEPS; step += 1) {
      const beat = segmentStart + (segmentEnd - segmentStart) * (step / EASE_STEPS);
      const value = evaluateAutomationAt(lane.points, beat);
      if (value !== undefined) {
        param.linearRampToValueAtTime(mapValue(value), beatToTime(beat));
      }
    }
  }
}

export interface AutomationScheduleOptions {
  readonly cancelExisting?:
    | boolean
    | ((lane: Readonly<AutomationLane>, param: AudioParam) => boolean);
}

/** Shared by realtime lookahead and OfflineAudioContext rendering. */
export function scheduleAutomationRange(
  project: Readonly<Project>,
  fromBeat: number,
  toBeat: number,
  beatToTime: (beat: number) => number,
  resolveTarget: AutomationTargetResolver,
  options: AutomationScheduleOptions = {},
): void {
  if (!(toBeat > fromBeat)) return;
  for (const lane of project.automation) {
    const binding = resolveTarget(lane.target, project);
    if (!binding) continue;
    const cancelExisting =
      typeof options.cancelExisting === "function"
        ? options.cancelExisting(lane, binding.param)
        : (options.cancelExisting ?? false);
    scheduleLane(lane, binding, fromBeat, toBeat, beatToTime, cancelExisting);
  }
}

export function applyAutomationAtBeat(
  project: Readonly<Project>,
  beat: number,
  when: number,
  resolveTarget: AutomationTargetResolver,
): void {
  for (const lane of project.automation) {
    const value = evaluateAutomationAt(lane.points, beat);
    const binding = resolveTarget(lane.target, project);
    if (value === undefined || !binding) continue;
    cancelAt(binding.param, when);
    binding.param.setValueAtTime(binding.mapValue(value), when);
  }
}
