import { getTrackNode, readMeter } from "./tracks/trackGraph";

export interface MeterReading {
  readonly rms: number;
  readonly peak: number;
}

export type MeterSubscriber = (
  reading: MeterReading,
  frameTimeMs: number,
) => void;

export interface MeterBus {
  subscribe(trackId: string, subscriber: MeterSubscriber): () => void;
  setActive(active: boolean): void;
  isActive(): boolean;
  dispose(): void;
}

interface MeterBusDependencies {
  readonly requestFrame: (callback: FrameRequestCallback) => number;
  readonly cancelFrame: (handle: number) => void;
  readonly readTrack: (trackId: string) => MeterReading;
}

const FRAME_INTERVAL_MS = 1000 / 30;
const SILENCE: MeterReading = Object.freeze({ rms: 0, peak: 0 });

const browserDependencies: MeterBusDependencies = {
  requestFrame: (callback) => window.requestAnimationFrame(callback),
  cancelFrame: (handle) => window.cancelAnimationFrame(handle),
  readTrack: (trackId) => {
    const node = getTrackNode(trackId);
    return node ? readMeter(node) : SILENCE;
  },
};

/**
 * Creates a meter fan-out loop. A track is sampled at most once per 30fps tick,
 * regardless of how many views subscribe to it.
 */
export function createMeterBus(
  dependencies: MeterBusDependencies = browserDependencies,
): MeterBus {
  const subscribers = new Map<string, Set<MeterSubscriber>>();
  let active = true;
  let disposed = false;
  let frameHandle: number | null = null;
  let lastSampleTimeMs: number | null = null;

  const cancelLoop = (): void => {
    if (frameHandle !== null) dependencies.cancelFrame(frameHandle);
    frameHandle = null;
    lastSampleTimeMs = null;
  };

  const scheduleNext = (): void => {
    if (disposed || !active || subscribers.size === 0 || frameHandle !== null) return;
    frameHandle = dependencies.requestFrame(tick);
  };

  const sample = (frameTimeMs: number): void => {
    for (const [trackId, listeners] of [...subscribers]) {
      if (listeners.size === 0) continue;
      const reading = dependencies.readTrack(trackId);
      for (const listener of [...listeners]) listener(reading, frameTimeMs);
    }
  };

  function tick(frameTimeMs: number): void {
    frameHandle = null;
    if (disposed || !active || subscribers.size === 0) return;
    if (
      lastSampleTimeMs === null ||
      frameTimeMs - lastSampleTimeMs >= FRAME_INTERVAL_MS - 0.25
    ) {
      lastSampleTimeMs = frameTimeMs;
      sample(frameTimeMs);
    }
    scheduleNext();
  }

  return {
    subscribe: (trackId, subscriber) => {
      if (disposed) return () => undefined;
      let listeners = subscribers.get(trackId);
      if (!listeners) {
        listeners = new Set();
        subscribers.set(trackId, listeners);
      }
      listeners.add(subscriber);
      scheduleNext();

      let subscribed = true;
      return () => {
        if (!subscribed) return;
        subscribed = false;
        const current = subscribers.get(trackId);
        current?.delete(subscriber);
        if (current?.size === 0) subscribers.delete(trackId);
        if (subscribers.size === 0) cancelLoop();
      };
    },
    setActive: (nextActive) => {
      if (disposed || active === nextActive) return;
      active = nextActive;
      if (active) scheduleNext();
      else cancelLoop();
    },
    isActive: () => active && !disposed,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelLoop();
      subscribers.clear();
    },
  };
}

const sharedMeterBus = createMeterBus();

export function subscribeMeter(
  trackId: string,
  subscriber: MeterSubscriber,
): () => void {
  return sharedMeterBus.subscribe(trackId, subscriber);
}

/** Enables sampling only while the mixer view is visible. */
export function setMeterBusActive(active: boolean): void {
  sharedMeterBus.setActive(active);
}

