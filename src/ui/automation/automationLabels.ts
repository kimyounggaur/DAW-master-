import type { AutomationTarget } from "@/model/automation";
import type { Project } from "@/model/project";
import { DEVICE_LABELS, getDeviceParams } from "@/audio/devices/registry";
import { t } from "@/i18n";

export function automationTargetLabel(
  target: Readonly<AutomationTarget>,
  project: Readonly<Project>,
): string {
  const track = project.tracks.find((candidate) => candidate.id === target.trackId);
  const trackName = track?.name ?? t("automation.unknownTrack");
  if (target.kind === "trackVolume") return t("automation.trackVolume", { track: trackName });
  if (target.kind === "trackPan") return t("automation.trackPan", { track: trackName });
  if (target.kind === "trackSend") {
    const send = track?.mixer.sends[target.sendIndex ?? -1];
    const destination = project.tracks.find((candidate) => candidate.id === send?.targetTrackId);
    return t("automation.trackSend", {
      track: trackName,
      target: destination?.name ?? t("automation.noTarget"),
    });
  }
  if (!("deviceId" in target)) return t("automation.trackParameter", { track: trackName });
  const device = track?.devices.find((candidate) => candidate.id === target.deviceId);
  const param = device
    ? getDeviceParams(device.kind).find((candidate) => candidate.id === target.paramId)
    : undefined;
  return t("automation.deviceParameter", {
    track: trackName,
    device: device
      ? (DEVICE_LABELS[device.kind] ?? t("automation.device"))
      : t("automation.device"),
    parameter: param?.label ?? target.paramId,
  });
}
