import { useTransportStore } from "@/state/transportStore";
import { useProjectStore } from "@/state/projectStore";
import { secondsToBeats, beatsToSeconds } from "@/model/time";
import { clearAudioPlayback } from "./clipScheduler";
import { resetMetronomeMemory } from "./metronome";
import { createEngineClock, type AudioClock } from "./clock";

export interface ScheduleEvent {
  /** ctx time when event should fire */
  when: number;
  /** beat position at the time of event */
  beat: number;
}

export type EventProducer = (
  /** start beat (inclusive) */
  fromBeat: number,
  /** end beat (exclusive) */
  toBeat: number,
  /** translate beat → ctx time */
  beatToCtxTime: (beat: number) => number,
) => void;

const LOOKAHEAD_INTERVAL_MS = 25;
const SCHEDULE_AHEAD_S = 0.1;

const engineClock = createEngineClock();
let activeClock: AudioClock = engineClock;
let cancelTimer: (() => void) | null = null;
let nextScheduleBeat = 0;
let lastCtxTime = 0;
let producers: Set<EventProducer> = new Set();
let prevPlaying = false;

function scheduleStep(clock: AudioClock): void {
  const now = clock.now();
  const t = useTransportStore.getState();
  const bpm = useProjectStore.getState().project.meta.bpm;

  if (!t.isPlaying) {
    nextScheduleBeat = t.positionBeats;
    lastCtxTime = now;
    prevPlaying = false;
    return;
  }

  if (!prevPlaying) {
    nextScheduleBeat = t.positionBeats;
    lastCtxTime = now;
    prevPlaying = true;
  }

  const horizonCtx = now + SCHEDULE_AHEAD_S;
  // horizon in beats relative to scheduling cursor
  const ctxToBeat = (ctxTime: number) =>
    nextScheduleBeat + secondsToBeats(ctxTime - lastCtxTime, bpm);
  const beatToCtxTime = (beat: number) =>
    lastCtxTime + beatsToSeconds(beat - nextScheduleBeat, bpm);

  const horizonBeat = ctxToBeat(horizonCtx);
  if (horizonBeat <= nextScheduleBeat) return;

  // honor loop
  const loop = t.loop;
  if (loop.enabled && horizonBeat >= loop.endBeat) {
    // schedule up to loop end
    for (const p of producers) p(nextScheduleBeat, loop.endBeat, beatToCtxTime);
    const loopEndCtx = beatToCtxTime(loop.endBeat);
    // wrap to loopStart
    nextScheduleBeat = loop.startBeat;
    lastCtxTime = loopEndCtx;
    return;
  }

  for (const p of producers) p(nextScheduleBeat, horizonBeat, beatToCtxTime);
  // advance cursor
  lastCtxTime = horizonCtx;
  nextScheduleBeat = horizonBeat;
}

export function runSchedulerTick(clock: AudioClock = activeClock): void {
  scheduleStep(clock);
}

export function startScheduler(clock: AudioClock = engineClock): void {
  if (cancelTimer !== null) return;
  activeClock = clock;
  cancelTimer = clock.schedule(() => scheduleStep(clock), LOOKAHEAD_INTERVAL_MS);
}

export function stopScheduler(): void {
  cancelTimer?.();
  cancelTimer = null;
}

export function addProducer(p: EventProducer): () => void {
  producers.add(p);
  return () => producers.delete(p);
}

export function clearProducers(): void {
  producers = new Set();
}

/** Reset schedule cursor when user seeks. */
export function resyncSchedule(clock: AudioClock = activeClock): void {
  clearAudioPlayback();
  resetMetronomeMemory();
  nextScheduleBeat = useTransportStore.getState().positionBeats;
  lastCtxTime = clock.now();
  prevPlaying = false;
}
