export interface MidiTimestampSnapshot {
  contextTime: number;
  performanceNow: number;
  performanceTimeOrigin?: number;
}

const MAX_PAST_SECONDS = 1;
const MAX_FUTURE_SECONDS = 0.25;

/**
 * Translate a DOMHighResTimeStamp to AudioContext time. A few older engines
 * expose epoch-based event stamps, so timeOrigin is removed when necessary.
 */
export function midiTimestampToContextTime(
  eventTimestamp: number,
  snapshot: Readonly<MidiTimestampSnapshot>,
): number {
  const contextTime = Number.isFinite(snapshot.contextTime) ? Math.max(0, snapshot.contextTime) : 0;
  if (!Number.isFinite(eventTimestamp) || eventTimestamp <= 0) return contextTime;

  let normalizedTimestamp = eventTimestamp;
  const timeOrigin = snapshot.performanceTimeOrigin;
  if (eventTimestamp > 1_000_000_000 && Number.isFinite(timeOrigin) && (timeOrigin ?? 0) > 0) {
    normalizedTimestamp = eventTimestamp - (timeOrigin ?? 0);
  }

  if (!Number.isFinite(snapshot.performanceNow)) return contextTime;
  const deltaSeconds = (normalizedTimestamp - snapshot.performanceNow) / 1_000;
  const boundedDelta = Math.max(-MAX_PAST_SECONDS, Math.min(MAX_FUTURE_SECONDS, deltaSeconds));
  return Math.max(0, contextTime + boundedDelta);
}

export function midiTimestampToBeat(
  eventTimestamp: number,
  snapshot: Readonly<MidiTimestampSnapshot>,
  currentBeat: number,
  bpm: number,
): number {
  const safeBeat = Number.isFinite(currentBeat) ? Math.max(0, currentBeat) : 0;
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  const eventContextTime = midiTimestampToContextTime(eventTimestamp, snapshot);
  return Math.max(
    0,
    safeBeat + (eventContextTime - Math.max(0, snapshot.contextTime)) * (safeBpm / 60),
  );
}
