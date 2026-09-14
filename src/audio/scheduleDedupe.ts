import {
  currentGeneration,
  isPlaybackGenerationActive,
} from "./playbackSession";

export const DEFAULT_DEDUPE_GC_TICKS = 128;
export const DEFAULT_DEDUPE_RETENTION_SECONDS = 2;
export const DEFAULT_DEDUPE_MAX_PENDING_SECONDS = 30;

export type ScheduleEventId = string | number;

export interface ScheduleIdentity {
  readonly generation: number;
  readonly source: string;
  readonly owner: string;
  readonly event: ScheduleEventId;
  readonly track?: string;
  readonly clipId?: string;
}

export interface ScheduleToken {
  readonly key: string;
  readonly generation: number;
  readonly reservationId: number;
}

export interface ScheduleReservationOptions {
  /** Keep the reservation alive until async preparation explicitly resolves. */
  readonly pending?: boolean;
  /** Do not collect the identity before this absolute AudioContext time. */
  readonly retainUntil?: number;
}

export interface ScheduleDedupeOptions {
  readonly getGeneration?: () => number;
  readonly isGenerationValid?: (generation: number) => boolean;
  readonly gcEveryTicks?: number;
  readonly retentionSeconds?: number;
  /** Maximum time an unresolved async reservation may stay alive. */
  readonly maxPendingSeconds?: number;
}

interface ScheduleEntry {
  readonly token: ScheduleToken;
  readonly scheduledAt: number;
  readonly pendingSince: number;
  readonly track: string | null;
  readonly clipId: string | null;
  pending: boolean;
  retainUntil: number;
}

function keyPart(value: ScheduleEventId): string {
  return encodeURIComponent(String(value));
}

function assertGeneration(generation: number): void {
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new RangeError("generation must be a non-negative safe integer");
  }
}

function assertScheduledTime(scheduledAt: number): void {
  if (!Number.isFinite(scheduledAt)) {
    throw new RangeError("scheduledAt must be finite");
  }
}

function assertRetainUntil(retainUntil: number): void {
  if (!Number.isFinite(retainUntil)) {
    throw new RangeError("retainUntil must be finite");
  }
}

export function makeScheduleKey(identity: ScheduleIdentity): string {
  assertGeneration(identity.generation);
  const track = identity.track === undefined ? "" : keyPart(identity.track);
  return [
    identity.generation,
    keyPart(identity.source),
    keyPart(identity.owner),
    keyPart(identity.event),
    track,
  ].join(":");
}

/**
 * Generation-aware duplicate suppression with an opaque reservation token.
 * Reserve before starting async work, then validate the returned token before
 * creating or starting an audio source.
 */
export class ScheduleDedupe {
  private readonly entries = new Map<string, ScheduleEntry>();
  private readonly isGenerationValid: (generation: number) => boolean;
  private readonly gcEveryTicks: number;
  private readonly retentionSeconds: number;
  private readonly maxPendingSeconds: number;
  private tickCount = 0;
  private nextReservationId = 1;

  constructor(options: ScheduleDedupeOptions = {}) {
    const getGeneration = options.getGeneration ?? currentGeneration;
    this.isGenerationValid =
      options.isGenerationValid ??
      (options.getGeneration
        ? (candidate) => candidate === getGeneration()
        : isPlaybackGenerationActive);
    this.gcEveryTicks = options.gcEveryTicks ?? DEFAULT_DEDUPE_GC_TICKS;
    this.retentionSeconds =
      options.retentionSeconds ?? DEFAULT_DEDUPE_RETENTION_SECONDS;
    this.maxPendingSeconds =
      options.maxPendingSeconds ?? DEFAULT_DEDUPE_MAX_PENDING_SECONDS;

    if (!Number.isSafeInteger(this.gcEveryTicks) || this.gcEveryTicks <= 0) {
      throw new RangeError("gcEveryTicks must be a positive safe integer");
    }
    if (!Number.isFinite(this.retentionSeconds) || this.retentionSeconds < 0) {
      throw new RangeError("retentionSeconds must be finite and non-negative");
    }
    if (!Number.isFinite(this.maxPendingSeconds) || this.maxPendingSeconds < 0) {
      throw new RangeError("maxPendingSeconds must be finite and non-negative");
    }
  }

  get size(): number {
    return this.entries.size;
  }

  /** Returns null for a duplicate or an already-stale generation. */
  reserve(
    identity: ScheduleIdentity,
    scheduledAt: number,
    options: ScheduleReservationOptions = {},
  ): ScheduleToken | null {
    assertScheduledTime(scheduledAt);
    const retainUntil = options.retainUntil ?? scheduledAt;
    assertRetainUntil(retainUntil);
    if (!this.isGenerationValid(identity.generation)) return null;

    const key = makeScheduleKey(identity);
    if (this.entries.has(key)) return null;

    const token = Object.freeze({
      key,
      generation: identity.generation,
      reservationId: this.nextReservationId,
    });
    this.nextReservationId += 1;
    this.entries.set(key, {
      token,
      scheduledAt,
      pendingSince: scheduledAt,
      track: identity.track ?? null,
      clipId: identity.clipId ?? null,
      pending: options.pending ?? false,
      retainUntil: Math.max(scheduledAt, retainUntil),
    });
    return token;
  }

  /**
   * Checks opaque reservation identity, not the latest playback generation.
   * A natural loop wrap advances the generation while pre-wrap async work may
   * still be resolving. Command discontinuities clear the map, which is what
   * makes their outstanding tokens stale.
   */
  isTokenCurrent(token: ScheduleToken): boolean {
    const entry = this.entries.get(token.key);
    return entry?.token === token;
  }

  /**
   * Mark async preparation complete and optionally retain the event through a
   * known long-running end time. Returns false if a command already invalidated
   * the reservation.
   */
  resolve(token: ScheduleToken, retainUntil?: number): boolean {
    if (retainUntil !== undefined) assertRetainUntil(retainUntil);
    const entry = this.entries.get(token.key);
    if (entry?.token !== token) return false;
    entry.pending = false;
    if (retainUntil !== undefined) {
      entry.retainUntil = Math.max(
        entry.scheduledAt,
        entry.retainUntil,
        retainUntil,
      );
    }
    return true;
  }

  /** Releases a failed/cancelled reservation without touching a newer token. */
  release(token: ScheduleToken): boolean {
    const entry = this.entries.get(token.key);
    if (entry?.token !== token) return false;
    return this.entries.delete(token.key);
  }

  has(identity: ScheduleIdentity): boolean {
    return this.entries.has(makeScheduleKey(identity));
  }

  /** Runs the sliding-window collection every 128 calls by default. */
  tick(nowCtx: number): number {
    assertScheduledTime(nowCtx);
    this.tickCount += 1;
    if (this.tickCount % this.gcEveryTicks !== 0) return 0;
    return this.collectExpired(nowCtx);
  }

  collectExpired(nowCtx: number): number {
    assertScheduledTime(nowCtx);
    const cutoff = nowCtx - this.retentionSeconds;
    const pendingCutoff = nowCtx - this.maxPendingSeconds;
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.pending) {
        if (entry.pendingSince >= pendingCutoff) continue;
      } else if (entry.retainUntil >= cutoff) {
        continue;
      }
      this.entries.delete(key);
      removed += 1;
    }
    return removed;
  }

  clearTrack(track: string): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.track !== track) continue;
      this.entries.delete(key);
      removed += 1;
    }
    return removed;
  }

  /** Remove every occurrence/reservation owned by one project clip. */
  clearClip(clipId: string): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (entry.clipId !== clipId) continue;
      this.entries.delete(key);
      removed += 1;
    }
    return removed;
  }

  /** Remove only a track's lookahead reservations at or after a switch time. */
  clearTrackFrom(track: string, scheduledAtInclusive: number): number {
    assertScheduledTime(scheduledAtInclusive);
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (
        entry.track !== track ||
        entry.scheduledAt < scheduledAtInclusive
      ) {
        continue;
      }
      this.entries.delete(key);
      removed += 1;
    }
    return removed;
  }

  sizeForTrack(track: string): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.track === track) count += 1;
    }
    return count;
  }

  clear(): number {
    const removed = this.entries.size;
    this.entries.clear();
    return removed;
  }
}

export function createScheduleDedupe(
  options?: ScheduleDedupeOptions,
): ScheduleDedupe {
  return new ScheduleDedupe(options);
}

export const scheduleDedupe = createScheduleDedupe();
