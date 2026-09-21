import type { AutomationTarget } from "@/model/automation";
import type { Project } from "@/model/project";
import { dbToLinear } from "@/audio/engine";
import { getTrackNode, getSendGainNode } from "@/audio/tracks/trackGraph";
import { getDeviceAutomationParam } from "@/audio/devices/chain";
import { getSchedulableDeviceParams } from "@/audio/devices/registry";

export interface AutomationParamBinding {
  readonly param: AudioParam;
  readonly mapValue: (value: number) => number;
}

export type AutomationTargetResolver = (
  target: Readonly<AutomationTarget>,
  project: Readonly<Project>,
) => AutomationParamBinding | null;

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export const resolveRealtimeAutomationTarget: AutomationTargetResolver = (target, project) => {
  const track = project.tracks.find((candidate) => candidate.id === target.trackId);
  if (!track) return null;
  if (target.kind === "trackVolume") {
    const param = getTrackNode(track.id)?.gain.gain;
    return param ? { param, mapValue: (value) => dbToLinear(clamp(value, -60, 12)) } : null;
  }
  if (target.kind === "trackPan") {
    const param = getTrackNode(track.id)?.pan.pan;
    return param ? { param, mapValue: (value) => clamp(value, -1, 1) } : null;
  }
  if (target.kind === "trackSend") {
    const send = track.mixer.sends[target.sendIndex ?? -1];
    if (!send) return null;
    const param = getSendGainNode(track.id, send.targetTrackId)?.gain;
    return param ? { param, mapValue: (value) => dbToLinear(clamp(value, -60, 12)) } : null;
  }
  if (!("deviceId" in target)) return null;
  const device = track.devices.find((candidate) => candidate.id === target.deviceId);
  const schema = device
    ? getSchedulableDeviceParams(device.kind).find((candidate) => candidate.id === target.paramId)
    : undefined;
  const param = getDeviceAutomationParam(track.id, target.deviceId, target.paramId);
  return schema && param
    ? { param, mapValue: (value) => clamp(value, schema.min, schema.max) }
    : null;
};

export function getAutomationBaseValue(
  target: Readonly<AutomationTarget>,
  project: Readonly<Project>,
): number | undefined {
  const track = project.tracks.find((candidate) => candidate.id === target.trackId);
  if (!track) return undefined;
  if (target.kind === "trackVolume") return track.mixer.volumeDb;
  if (target.kind === "trackPan") return track.mixer.pan;
  if (target.kind === "trackSend") return track.mixer.sends[target.sendIndex ?? -1]?.amountDb;
  if (!("deviceId" in target)) return undefined;
  const device = track.devices.find((candidate) => candidate.id === target.deviceId);
  const schema = device
    ? getSchedulableDeviceParams(device.kind).find((candidate) => candidate.id === target.paramId)
    : undefined;
  return device ? (device.params[target.paramId] ?? schema?.default) : undefined;
}
