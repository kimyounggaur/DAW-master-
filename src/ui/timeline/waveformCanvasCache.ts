import type { PeakData } from "@/audio/render/peaks";
import { pickLevel } from "@/audio/render/peaks";
import type { AudioClip } from "@/model/clip";
import { beatsToSeconds } from "@/model/time";
import { readCssVar } from "@/lib/canvas";

export const MAX_WAVEFORM_CACHE_ENTRIES = 50;

const MIN_CANVAS_DIMENSION = 1;
const MAX_WAVEFORM_CANVAS_WIDTH = 32_768;
const ZOOM_BUCKET_SIZE = 8;
const HEIGHT_BUCKET_SIZE = 8;

export type WaveformCanvas = OffscreenCanvas | HTMLCanvasElement;

export interface WaveformCacheEntry {
  readonly canvas: WaveformCanvas;
  readonly width: number;
  readonly height: number;
  readonly durationSeconds: number;
}

export interface VisibleWaveformRange {
  readonly sourceOffsetSeconds: number;
  readonly sourceDurationSeconds: number;
  readonly audibleDurationSeconds: number;
  readonly playbackRate: number;
}

type CanvasFactory = (width: number, height: number) => WaveformCanvas | null;

export function bucketWaveformZoom(pixelsPerSourceSecond: number): number {
  if (!Number.isFinite(pixelsPerSourceSecond) || pixelsPerSourceSecond <= 0) return 1;
  return Math.max(1, Math.round(pixelsPerSourceSecond / ZOOM_BUCKET_SIZE) * ZOOM_BUCKET_SIZE);
}

export function bucketWaveformHeight(height: number): number {
  if (!Number.isFinite(height) || height <= 0) return HEIGHT_BUCKET_SIZE;
  return Math.max(
    HEIGHT_BUCKET_SIZE,
    Math.round(height / HEIGHT_BUCKET_SIZE) * HEIGHT_BUCKET_SIZE,
  );
}

export function waveformCacheKey(
  sampleId: string,
  zoomBucket: number,
  heightBucket: number,
): string {
  return `${sampleId}:${zoomBucket}:${heightBucket}`;
}

/**
 * Return the source-buffer interval that is actually visible inside the clip.
 * Offset and clip trim are expressed in transport beats, while pitch controls
 * how quickly source seconds pass through that transport interval.
 */
export function getVisibleWaveformRange(
  clip: Pick<AudioClip, "offsetBeats" | "lengthBeats" | "pitchSemitones">,
  bpm: number,
  sampleDurationSeconds: number,
): VisibleWaveformRange | null {
  if (
    !Number.isFinite(bpm) ||
    bpm <= 0 ||
    !Number.isFinite(sampleDurationSeconds) ||
    sampleDurationSeconds <= 0 ||
    !Number.isFinite(clip.offsetBeats) ||
    clip.offsetBeats < 0 ||
    !Number.isFinite(clip.lengthBeats) ||
    clip.lengthBeats <= 0 ||
    !Number.isFinite(clip.pitchSemitones)
  ) {
    return null;
  }

  const playbackRate = 2 ** (clip.pitchSemitones / 12);
  if (!Number.isFinite(playbackRate) || playbackRate <= 0) return null;

  const sourceOffsetSeconds = beatsToSeconds(clip.offsetBeats, bpm);
  if (sourceOffsetSeconds >= sampleDurationSeconds) return null;

  const clipDurationSeconds = beatsToSeconds(clip.lengthBeats, bpm);
  // Playback owns no more than the unpitched clip region, and the canvas only
  // shows the part that can be consumed before the visible clip rectangle ends.
  const playableSourceSeconds = Math.min(
    clipDurationSeconds,
    sampleDurationSeconds - sourceOffsetSeconds,
  );
  const sourceDurationSeconds = Math.min(
    playableSourceSeconds,
    clipDurationSeconds * playbackRate,
  );
  if (sourceDurationSeconds <= 0) return null;

  return {
    sourceOffsetSeconds,
    sourceDurationSeconds,
    audibleDurationSeconds: sourceDurationSeconds / playbackRate,
    playbackRate,
  };
}

function defaultCanvasFactory(width: number, height: number): WaveformCanvas | null {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function getSurfaceContext(
  canvas: WaveformCanvas,
): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  return canvas.getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
}

export class WaveformCanvasCache {
  private readonly entries = new Map<string, WaveformCacheEntry>();

  constructor(
    private readonly maxEntries = MAX_WAVEFORM_CACHE_ENTRIES,
    private readonly canvasFactory: CanvasFactory = defaultCanvasFactory,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  keys(): string[] {
    return Array.from(this.entries.keys());
  }

  clear(): void {
    this.entries.clear();
  }

  get(
    sampleId: string,
    peaks: PeakData,
    pixelsPerSourceSecond: number,
    height: number,
  ): WaveformCacheEntry | null {
    if (!sampleId || peaks.duration <= 0) return null;
    const zoomBucket = bucketWaveformZoom(pixelsPerSourceSecond);
    const heightBucket = bucketWaveformHeight(height);
    const key = waveformCacheKey(sampleId, zoomBucket, heightBucket);
    const cached = this.entries.get(key);
    if (cached) {
      // Map insertion order is the LRU order; a read promotes the entry.
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached;
    }

    const width = Math.max(
      MIN_CANVAS_DIMENSION,
      Math.min(MAX_WAVEFORM_CANVAS_WIDTH, Math.ceil(peaks.duration * zoomBucket)),
    );
    const canvas = this.canvasFactory(width, heightBucket);
    if (!canvas) return null;
    const ctx = getSurfaceContext(canvas);
    if (!ctx) return null;

    drawCachedWaveform(ctx, peaks, width, heightBucket);
    const entry: WaveformCacheEntry = {
      canvas,
      width,
      height: heightBucket,
      durationSeconds: peaks.duration,
    };
    this.entries.set(key, entry);
    this.trim();
    return entry;
  }

  private trim(): void {
    const limit = Math.max(1, this.maxEntries);
    while (this.entries.size > limit) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

function drawCachedWaveform(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  peaks: PeakData,
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);
  const pixelsPerSecond = width / peaks.duration;
  const samplesPerPixel = peaks.sampleRate / pixelsPerSecond;
  const level = pickLevel(peaks, samplesPerPixel);
  if (!level) return;

  const center = height / 2;
  const amplitude = Math.max(0, height / 2 - 1);
  ctx.strokeStyle = readCssVar("--canvas-waveform-stroke");
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let px = 0; px < width; px += 1) {
    const sourceSample = ((px + 0.5) / pixelsPerSecond) * peaks.sampleRate;
    const bucket = Math.min(level.min.length - 1, Math.floor(sourceSample / level.ratio));
    const min = level.min[bucket] ?? 0;
    const max = level.max[bucket] ?? 0;
    const x = px + 0.5;
    ctx.moveTo(x, center + min * amplitude);
    ctx.lineTo(x, center + max * amplitude);
  }
  ctx.stroke();
}

export const waveformCanvasCache = new WaveformCanvasCache();
