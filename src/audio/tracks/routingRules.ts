import type { Send, Track } from "@/model/track";

export interface SendRoute extends Send {
  readonly sourceTrackId: string;
}

type Adjacency = ReadonlyMap<string, ReadonlySet<string>>;

function hasPath(
  adjacency: Adjacency,
  startTrackId: string,
  targetTrackId: string,
): boolean {
  if (startTrackId === targetTrackId) return true;

  const visited = new Set<string>();
  const pending = [startTrackId];
  while (pending.length > 0) {
    const trackId = pending.pop();
    if (trackId === undefined || visited.has(trackId)) continue;
    visited.add(trackId);

    for (const nextTrackId of adjacency.get(trackId) ?? []) {
      if (nextTrackId === targetTrackId) return true;
      if (!visited.has(nextTrackId)) pending.push(nextTrackId);
    }
  }
  return false;
}

function adjacencyFromTracks(tracks: readonly Track[]): Map<string, Set<string>> {
  const trackIds = new Set(tracks.map((track) => track.id));
  const adjacency = new Map<string, Set<string>>();

  for (const track of tracks) {
    const targets = new Set<string>();
    for (const send of track.mixer.sends) {
      if (trackIds.has(send.targetTrackId)) targets.add(send.targetTrackId);
    }
    adjacency.set(track.id, targets);
  }
  return adjacency;
}

/**
 * Returns true when adding fromTrackId -> toTrackId would introduce a send
 * feedback cycle. Existing corrupt cycles are bounded by the visited set.
 */
export function wouldCreateCycle(
  tracks: readonly Track[],
  fromTrackId: string,
  toTrackId: string,
): boolean {
  if (fromTrackId === toTrackId) return true;
  return hasPath(adjacencyFromTracks(tracks), toTrackId, fromTrackId);
}

/**
 * Produces a deterministic, acyclic routing plan from persisted sends.
 * Invalid edges are ignored so a malformed project cannot create feedback,
 * NaN AudioParams, or connections to missing nodes.
 */
export function buildValidSendPlan(tracks: readonly Track[]): SendRoute[] {
  const tracksById = new Map(tracks.map((track) => [track.id, track]));
  const accepted = new Map<string, Set<string>>();
  const routes: SendRoute[] = [];

  for (const track of tracks) accepted.set(track.id, new Set());

  for (const track of tracks) {
    // Every non-master strip already feeds the master. A send originating at
    // the master would feed its own upstream graph and is always unsafe.
    if (track.type === "master") continue;

    const sourceTargets = accepted.get(track.id);
    if (!sourceTargets) continue;

    for (const send of track.mixer.sends) {
      const targetTrackId = send.targetTrackId;
      const target = tracksById.get(targetTrackId);
      if (
        !target ||
        (target.type !== "bus" && target.type !== "master") ||
        !Number.isFinite(send.amountDb) ||
        sourceTargets.has(targetTrackId) ||
        hasPath(accepted, targetTrackId, track.id)
      ) {
        continue;
      }

      sourceTargets.add(targetTrackId);
      routes.push({
        sourceTrackId: track.id,
        targetTrackId,
        amountDb: send.amountDb,
        preFader: send.preFader,
      });
    }
  }

  return routes;
}
