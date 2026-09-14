export const PLAYBACK_GENERATION_REASONS = [
  "initial",
  "play",
  "pause",
  "stop",
  "seek",
  "loop-wrap",
  "loop-change",
  "tempo-change",
  "project-load",
  "manual",
] as const;

export type PlaybackGenerationReason =
  (typeof PLAYBACK_GENERATION_REASONS)[number];

export interface PlaybackSessionSnapshot {
  readonly generation: number;
  readonly reason: PlaybackGenerationReason;
}

let generation = 0;
let generationReason: PlaybackGenerationReason = "initial";
let commandGenerationFloor = 0;

export function currentGeneration(): number {
  return generation;
}

export function currentGenerationReason(): PlaybackGenerationReason {
  return generationReason;
}

export function currentPlaybackSession(): PlaybackSessionSnapshot {
  return Object.freeze({ generation, reason: generationReason });
}

/**
 * Whether a scheduling namespace still belongs to the active command epoch.
 * Natural-loop generations remain valid so selectively reproduced lookahead
 * can schedule the portion immediately before an already-discovered boundary.
 */
export function isPlaybackGenerationActive(candidate: number): boolean {
  return (
    Number.isSafeInteger(candidate) &&
    candidate >= commandGenerationFloor &&
    candidate <= generation
  );
}

/**
 * Starts a new scheduling namespace. The reason is retained for diagnostics and
 * makes every command-driven generation transition explicit at the call site.
 */
export function bumpGeneration(
  reason: PlaybackGenerationReason = "manual",
): number {
  generation += 1;
  generationReason = reason;
  if (reason !== "loop-wrap") commandGenerationFloor = generation;
  return generation;
}
