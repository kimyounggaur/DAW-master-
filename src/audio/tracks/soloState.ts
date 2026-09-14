import type { Track } from "@/model/track";
import { buildValidSendPlan } from "./routingRules";

/**
 * Computes the output-gate mute state without touching Web Audio nodes.
 * Bus and master strips do not start solo mode. Buses reached from a soloed
 * source remain audible, including recursive bus-to-bus send chains.
 */
export function computeEffectiveMute(
  tracks: readonly Track[],
): Map<string, boolean> {
  const tracksById = new Map(tracks.map((track) => [track.id, track]));
  const soloedSourceIds = tracks
    .filter(
      (track) =>
        track.type !== "bus" &&
        track.type !== "master" &&
        track.mixer.soloed,
    )
    .map((track) => track.id);
  const soloIsActive = soloedSourceIds.length > 0;
  const audibleTrackIds = new Set(soloedSourceIds);

  if (soloIsActive) {
    for (const track of tracks) {
      if (track.type === "master") audibleTrackIds.add(track.id);
    }

    const routesBySource = new Map<string, string[]>();
    for (const route of buildValidSendPlan(tracks)) {
      const target = tracksById.get(route.targetTrackId);
      if (!target || (target.type !== "bus" && target.type !== "master")) {
        continue;
      }
      const targets = routesBySource.get(route.sourceTrackId) ?? [];
      targets.push(route.targetTrackId);
      routesBySource.set(route.sourceTrackId, targets);
    }

    const pending = [...soloedSourceIds];
    while (pending.length > 0) {
      const sourceTrackId = pending.pop();
      if (sourceTrackId === undefined) continue;
      for (const targetTrackId of routesBySource.get(sourceTrackId) ?? []) {
        if (audibleTrackIds.has(targetTrackId)) continue;
        audibleTrackIds.add(targetTrackId);
        pending.push(targetTrackId);
      }
    }
  }

  const effectiveMute = new Map<string, boolean>();
  for (const track of tracks) {
    const mutedBySolo = soloIsActive && !audibleTrackIds.has(track.id);
    effectiveMute.set(track.id, track.mixer.muted || mutedBySolo);
  }
  return effectiveMute;
}
