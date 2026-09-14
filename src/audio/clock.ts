import { engine } from "./engine";

export interface AudioClock {
  now(): number;
  sampleRate(): number;
  schedule(callback: () => void, intervalMs: number): () => void;
}

export interface ManualAudioClock extends AudioClock {
  /** Advance time and run every scheduled callback that becomes due. */
  advance(seconds: number): void;
  /** Advance to the next scheduled callback and run one clock tick. */
  tick(): void;
}

export function createEngineClock(): AudioClock {
  return {
    now: () => engine.currentTime,
    sampleRate: () => engine.sampleRate,
    schedule: (callback, intervalMs) => {
      const timerId = globalThis.setInterval(callback, intervalMs);
      return () => globalThis.clearInterval(timerId);
    },
  };
}

interface ManualSchedule {
  id: number;
  callback: () => void;
  intervalSeconds: number;
  nextRunAt: number;
}

export function createManualClock(
  initialTime = 0,
  clockSampleRate = 48_000,
): ManualAudioClock {
  if (!Number.isFinite(initialTime) || initialTime < 0) {
    throw new RangeError("initialTime must be a finite, non-negative number");
  }
  if (!Number.isFinite(clockSampleRate) || clockSampleRate <= 0) {
    throw new RangeError("sampleRate must be a finite, positive number");
  }

  let currentTime = initialTime;
  let nextScheduleId = 1;
  const schedules = new Map<number, ManualSchedule>();
  const timeEpsilon = 1e-9;

  const nextSchedule = (limit: number): ManualSchedule | null => {
    let result: ManualSchedule | null = null;
    for (const schedule of schedules.values()) {
      if (schedule.nextRunAt > limit + timeEpsilon) continue;
      if (
        result === null ||
        schedule.nextRunAt < result.nextRunAt ||
        (schedule.nextRunAt === result.nextRunAt && schedule.id < result.id)
      ) {
        result = schedule;
      }
    }
    return result;
  };

  const advanceTo = (targetTime: number): void => {
    let due = nextSchedule(targetTime);
    while (due) {
      currentTime = Math.min(due.nextRunAt, targetTime);
      due.nextRunAt += due.intervalSeconds;
      due.callback();
      due = nextSchedule(targetTime);
    }
    currentTime = targetTime;
  };

  return {
    now: () => currentTime,
    sampleRate: () => clockSampleRate,
    schedule: (callback, intervalMs) => {
      if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
        throw new RangeError("intervalMs must be a finite, positive number");
      }
      const id = nextScheduleId;
      nextScheduleId += 1;
      schedules.set(id, {
        id,
        callback,
        intervalSeconds: intervalMs / 1_000,
        nextRunAt: currentTime + intervalMs / 1_000,
      });
      return () => {
        schedules.delete(id);
      };
    },
    advance: (seconds) => {
      if (!Number.isFinite(seconds) || seconds < 0) {
        throw new RangeError("seconds must be a finite, non-negative number");
      }
      advanceTo(currentTime + seconds);
    },
    tick: () => {
      const due = nextSchedule(Number.POSITIVE_INFINITY);
      if (due) advanceTo(due.nextRunAt);
    },
  };
}
