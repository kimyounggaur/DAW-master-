export interface FrameHistogramBucket {
  readonly upToMs: number;
  readonly count: number;
}

export interface PerformanceSnapshot {
  readonly fps: number;
  readonly frameP95Ms: number;
  readonly sampleCount: number;
  readonly rerenderCount: number;
}

const DEFAULT_CAPACITY = 300;
const PUBLISH_INTERVAL_MS = 250;
const FRAME_BUCKETS_MS = [4, 6, 8, 10, 12, 16.67, 20, 25, 33.33, 50, 100];

export class FrameTimeHistogram {
  private readonly samples: Float64Array;
  private nextIndex = 0;
  private count = 0;
  private previousFrameTimeMs: number | null = null;

  constructor(capacity = DEFAULT_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError("capacity must be a positive integer");
    }
    this.samples = new Float64Array(capacity);
  }

  recordFrame(frameTimeMs: number): void {
    if (!Number.isFinite(frameTimeMs)) return;
    const previous = this.previousFrameTimeMs;
    this.previousFrameTimeMs = frameTimeMs;
    if (previous === null) return;
    const duration = frameTimeMs - previous;
    // Long visibility/background gaps are not rendering work and would make
    // the foreground percentile meaningless.
    if (duration <= 0 || duration > 1000) return;
    this.samples[this.nextIndex] = duration;
    this.nextIndex = (this.nextIndex + 1) % this.samples.length;
    this.count = Math.min(this.samples.length, this.count + 1);
  }

  resetClock(): void {
    this.previousFrameTimeMs = null;
  }

  clear(): void {
    this.samples.fill(0);
    this.nextIndex = 0;
    this.count = 0;
    this.previousFrameTimeMs = null;
  }

  snapshot(rerenderCount = 0): PerformanceSnapshot {
    if (this.count === 0) {
      return { fps: 0, frameP95Ms: 0, sampleCount: 0, rerenderCount };
    }
    const values = Array.from(this.samples.subarray(0, this.count));
    values.sort((left, right) => left - right);
    const total = values.reduce((sum, value) => sum + value, 0);
    const percentileIndex = Math.min(
      values.length - 1,
      Math.ceil(values.length * 0.95) - 1,
    );
    return {
      fps: total > 0 ? 1000 / (total / values.length) : 0,
      frameP95Ms: values[percentileIndex] ?? 0,
      sampleCount: values.length,
      rerenderCount,
    };
  }

  buckets(): readonly FrameHistogramBucket[] {
    const counts = new Array<number>(FRAME_BUCKETS_MS.length + 1).fill(0);
    for (const duration of this.samples.subarray(0, this.count)) {
      const index = FRAME_BUCKETS_MS.findIndex((boundary) => duration <= boundary);
      const bucketIndex = index < 0 ? FRAME_BUCKETS_MS.length : index;
      counts[bucketIndex] = (counts[bucketIndex] ?? 0) + 1;
    }
    return counts.map((count, index) => ({
      upToMs: FRAME_BUCKETS_MS[index] ?? Number.POSITIVE_INFINITY,
      count,
    }));
  }
}

type PerformanceSubscriber = (snapshot: PerformanceSnapshot) => void;

const frameHistogram = new FrameTimeHistogram();
const subscribers = new Set<PerformanceSubscriber>();
const renderCounts = new Map<string, number>();
let rerenderCount = 0;
let frameHandle: number | null = null;
let lastPublishTimeMs = 0;

function publish(): void {
  const snapshot = frameHistogram.snapshot(rerenderCount);
  for (const subscriber of [...subscribers]) subscriber(snapshot);
}

function frameTick(frameTimeMs: number): void {
  frameHandle = null;
  frameHistogram.recordFrame(frameTimeMs);
  if (frameTimeMs - lastPublishTimeMs >= PUBLISH_INTERVAL_MS) {
    lastPublishTimeMs = frameTimeMs;
    publish();
  }
  if (subscribers.size > 0) frameHandle = requestAnimationFrame(frameTick);
}

function startFrameLoop(): void {
  if (frameHandle !== null || typeof requestAnimationFrame === "undefined") return;
  frameHistogram.resetClock();
  lastPublishTimeMs = 0;
  frameHandle = requestAnimationFrame(frameTick);
}

function stopFrameLoop(): void {
  if (frameHandle !== null && typeof cancelAnimationFrame !== "undefined") {
    cancelAnimationFrame(frameHandle);
  }
  frameHandle = null;
  frameHistogram.resetClock();
}

export function subscribePerformance(
  subscriber: PerformanceSubscriber,
): () => void {
  subscribers.add(subscriber);
  subscriber(frameHistogram.snapshot(rerenderCount));
  startFrameLoop();
  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0) stopFrameLoop();
  };
}

/** Call at a component render boundary when diagnosing React churn. */
export function recordRender(label = "unknown"): void {
  rerenderCount += 1;
  renderCounts.set(label, (renderCounts.get(label) ?? 0) + 1);
}

export function getRenderCounts(): ReadonlyMap<string, number> {
  return new Map(renderCounts);
}

export function getPerformanceSnapshot(): PerformanceSnapshot {
  return frameHistogram.snapshot(rerenderCount);
}

export function isPerfOverlayEnabled(
  search = typeof location === "undefined" ? "" : location.search,
  isDevelopment = import.meta.env.DEV,
): boolean {
  return isDevelopment && new URLSearchParams(search).get("perf") === "1";
}

/**
 * Installs the development-only diagnostics without introducing React state or
 * production work. Call once from App setup; the returned function cleans up.
 */
export function installPerfOverlay(): () => void {
  if (!isPerfOverlayEnabled() || typeof document === "undefined") {
    return () => undefined;
  }
  const overlay = document.createElement("output");
  overlay.dataset.flowdawPerf = "true";
  overlay.setAttribute("aria-label", "FlowDAW performance metrics");
  overlay.style.cssText = [
    "position:fixed",
    "right:var(--space-3)",
    "bottom:var(--space-3)",
    "z-index:9999",
    "min-width:132px",
    "padding:var(--space-2) var(--space-3)",
    "border:1px solid var(--border)",
    "border-radius:var(--radius-sm)",
    "background:var(--bg-1)",
    "color:var(--fg-0)",
    "font:12px/1.5 ui-monospace,monospace",
    "white-space:pre",
    "pointer-events:none",
  ].join(";");
  document.body.append(overlay);
  const unsubscribe = subscribePerformance((snapshot) => {
    overlay.textContent = [
      `FPS ${snapshot.fps.toFixed(1)}`,
      `p95 ${snapshot.frameP95Ms.toFixed(1)} ms`,
      `renders ${snapshot.rerenderCount}`,
    ].join("\n");
  });
  return () => {
    unsubscribe();
    overlay.remove();
  };
}

export function resetPerformanceMetrics(): void {
  frameHistogram.clear();
  rerenderCount = 0;
  renderCounts.clear();
}
