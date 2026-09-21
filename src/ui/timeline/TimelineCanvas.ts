import type { Project } from "@/model/project";
import type { Clip } from "@/model/clip";
import type { Track } from "@/model/track";
import { setupHiDPI, strokeLineV, strokeLineH, readCssVar } from "@/lib/canvas";
import { isMotionFrameDue, prefersReducedMotion } from "@/ui/common/motionPreference";
import {
  AUTOMATION_LANE_H,
  buildLayout,
  HEADER_W,
  RULER_H,
  beatToX,
  xToBeat,
  getTrackAtY,
  getAutomationLaneAtY,
} from "./timelineGeom";
import { evaluateAutomationAt } from "@/audio/automation/evaluate";
import { beatsToBarPos } from "@/model/time";
import { getPeaksSync, onPeaksReady, preloadPeaks } from "@/storage/peakCache";
import { getVisibleWaveformRange, waveformCanvasCache } from "./waveformCanvasCache";
import { drawMissingSampleOverlay, MISSING_SAMPLE_LABEL } from "./missingSampleDrawing";

export interface TimelineDeps {
  getProject: () => Project;
  getZoomX: () => number;
  getZoomY: () => number;
  getScrollX: () => number;
  getScrollY: () => number;
  getPositionBeats: () => number;
  subscribePosition: (listener: (beat: number) => void) => () => void;
  getSelectedClipIds: () => ReadonlySet<string>;
  getExpandedAutomationLaneIds?: () => ReadonlySet<string>;
  getMissingSampleIds?: () => ReadonlySet<string>;
  getLoop: () => { enabled: boolean; startBeat: number; endBeat: number };
}

export interface TimelineCanvasLayers {
  readonly background: HTMLCanvasElement;
  readonly content: HTMLCanvasElement;
  readonly overlay: HTMLCanvasElement;
}

export interface TimelineGhostOverlay {
  readonly trackId: string;
  readonly startBeat: number;
  readonly lengthBeats: number;
  readonly color?: string;
  readonly invalid?: boolean;
}

export interface TimelineMarqueeOverlay {
  readonly startX: number;
  readonly startY: number;
  readonly endX: number;
  readonly endY: number;
}

export interface TimelineDragOverlay {
  readonly ghosts?: readonly TimelineGhostOverlay[];
  readonly dimmedClipIds?: readonly string[];
  readonly snapBeat?: number;
  readonly marquee?: TimelineMarqueeOverlay;
}

export interface TimelineDropOverlay extends TimelineGhostOverlay {
  readonly label?: string;
  readonly fullTrack?: boolean;
}

export interface TimelineAccessibilityFocus {
  readonly trackId: string;
  readonly clipId: string | null;
}

interface TimelineContentColors {
  readonly selection: string;
  readonly danger: string;
  readonly foreground: string;
  readonly clipKindMuted: string;
  readonly waveformPlaceholder: string;
  readonly midiNote: string;
  readonly patternStep: string;
}

export type HitResult =
  | { kind: "empty"; trackId: string | null; beat: number }
  | { kind: "ruler"; beat: number }
  | { kind: "track-header"; trackId: string }
  | { kind: "automation-lane"; laneId: string; beat: number }
  | { kind: "clip"; clipId: string; handle: "body" | "right" | "left" };

export class TimelineCanvas {
  private backgroundCtx: CanvasRenderingContext2D;
  private contentCtx: CanvasRenderingContext2D;
  private overlayCtx: CanvasRenderingContext2D;
  private backgroundDirty = true;
  private contentDirty = true;
  private overlayDirty = true;
  private cssW = 0;
  private cssH = 0;
  private positionBeat: number;
  private dragOverlay: TimelineDragOverlay | null = null;
  private dropOverlay: TimelineDropOverlay | null = null;
  private accessibilityFocus: TimelineAccessibilityFocus | null = null;
  private dimmedClipIds = new Set<string>();
  private rafId: number | null = null;
  private lastOverlayFrameMs: number | null = null;
  private unsubPeaks: (() => void) | null = null;
  private unsubPosition: (() => void) | null = null;

  constructor(
    private readonly canvases: TimelineCanvasLayers,
    private readonly deps: TimelineDeps,
  ) {
    this.backgroundCtx = get2dContext(canvases.background);
    this.contentCtx = get2dContext(canvases.content);
    this.overlayCtx = get2dContext(canvases.overlay);
    this.positionBeat = deps.getPositionBeats();
    this.resize();
    this.unsubPeaks = onPeaksReady(() => this.invalidateContent());
    this.unsubPosition = deps.subscribePosition((beat) => {
      this.positionBeat = beat;
    });
    this.loop();
  }

  resize(): void {
    const host = this.canvases.overlay.parentElement;
    const rect = (host ?? this.canvases.overlay).getBoundingClientRect();
    if (rect.width !== this.cssW || rect.height !== this.cssH) {
      this.cssW = rect.width;
      this.cssH = rect.height;
      this.backgroundCtx = setupHiDPI(this.canvases.background, this.cssW, this.cssH);
      this.contentCtx = setupHiDPI(this.canvases.content, this.cssW, this.cssH);
      this.overlayCtx = setupHiDPI(this.canvases.overlay, this.cssW, this.cssH);
      this.invalidateViewport();
    }
  }

  /** Backwards-compatible full invalidation for editing helpers. */
  invalidate(): void {
    this.backgroundDirty = true;
    this.contentDirty = true;
    this.overlayDirty = true;
  }

  invalidateBackground(): void {
    this.backgroundDirty = true;
    this.overlayDirty = true;
  }

  invalidateContent(): void {
    this.contentDirty = true;
    this.overlayDirty = true;
  }

  /** Zoom and scroll change the projection of both retained layers. */
  invalidateViewport(): void {
    this.backgroundDirty = true;
    this.contentDirty = true;
    this.overlayDirty = true;
  }

  setDragOverlay(overlay: TimelineDragOverlay | null): void {
    const nextDimmed = new Set(overlay?.dimmedClipIds ?? []);
    if (!setsEqual(this.dimmedClipIds, nextDimmed)) {
      this.dimmedClipIds = nextDimmed;
      this.invalidateContent();
    }
    this.dragOverlay = overlay;
    this.overlayDirty = true;
  }

  setDropOverlay(overlay: TimelineDropOverlay | null): void {
    this.dropOverlay = overlay;
    this.overlayDirty = true;
  }

  setAccessibilityFocus(focus: TimelineAccessibilityFocus | null): void {
    this.accessibilityFocus = focus;
    this.overlayDirty = true;
  }

  getTrackAtViewportY(y: number): Track | null {
    if (y < RULER_H || y > this.cssH) return null;
    const project = this.deps.getProject();
    return getTrackAtY(this.buildCurrentLayout(project), project, y + this.deps.getScrollY());
  }

  destroy(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.unsubPeaks?.();
    this.unsubPeaks = null;
    this.unsubPosition?.();
    this.unsubPosition = null;
  }

  hitTest(x: number, y: number, handleRadius = 5): HitResult {
    const project = this.deps.getProject();
    const layout = this.buildCurrentLayout(project);
    const contentY = y + this.deps.getScrollY();

    if (y < RULER_H) {
      return x >= HEADER_W
        ? { kind: "ruler", beat: xToBeat(x, this.deps.getZoomX(), this.deps.getScrollX()) }
        : { kind: "empty", trackId: null, beat: 0 };
    }
    if (x < HEADER_W) {
      const track = getTrackAtY(layout, project, contentY);
      if (track) return { kind: "track-header", trackId: track.id };
      const lane = getAutomationLaneAtY(layout, project, contentY);
      if (lane) return { kind: "automation-lane", laneId: lane.id, beat: 0 };
      return { kind: "empty", trackId: null, beat: 0 };
    }

    const track = getTrackAtY(layout, project, contentY);
    const beat = xToBeat(x, this.deps.getZoomX(), this.deps.getScrollX());
    if (!track) {
      const lane = getAutomationLaneAtY(layout, project, contentY);
      return lane
        ? { kind: "automation-lane", laneId: lane.id, beat }
        : { kind: "empty", trackId: null, beat };
    }
    for (const clipId of track.timelineClips) {
      const clip = project.clips[clipId];
      if (!clip) continue;
      if (beat >= clip.startBeat && beat <= clip.startBeat + clip.lengthBeats) {
        const clipStartX = beatToX(clip.startBeat, this.deps.getZoomX(), this.deps.getScrollX());
        const clipEndX = beatToX(
          clip.startBeat + clip.lengthBeats,
          this.deps.getZoomX(),
          this.deps.getScrollX(),
        );
        const handle: "body" | "right" | "left" =
          x < clipStartX + handleRadius ? "left" : x > clipEndX - handleRadius ? "right" : "body";
        return { kind: "clip", clipId, handle };
      }
    }
    return { kind: "empty", trackId: track.id, beat };
  }

  private loop = (frameMs = performance.now()): void => {
    if (this.backgroundDirty) {
      this.renderBackground();
      this.backgroundDirty = false;
    }
    if (this.contentDirty) {
      this.renderContent();
      this.contentDirty = false;
    }
    if (
      this.overlayDirty ||
      isMotionFrameDue(prefersReducedMotion(), this.lastOverlayFrameMs, frameMs)
    ) {
      this.renderOverlay();
      this.overlayDirty = false;
      this.lastOverlayFrameMs = frameMs;
    }
    this.rafId = requestAnimationFrame(this.loop);
  };

  private renderBackground(): void {
    if (this.cssW === 0 || this.cssH === 0) return;
    const ctx = this.backgroundCtx;
    const project = this.deps.getProject();
    const layout = this.buildCurrentLayout(project);
    const zoomX = this.deps.getZoomX();
    const scrollX = this.deps.getScrollX();
    const scrollY = this.deps.getScrollY();
    const timeSig = project.meta.timeSig;
    const bg0 = readCssVar("--bg-0");
    const bg2 = readCssVar("--bg-2");
    const fg1 = readCssVar("--fg-1");
    const fg2 = readCssVar("--fg-2");
    const border = readCssVar("--border");

    ctx.clearRect(0, 0, this.cssW, this.cssH);
    ctx.fillStyle = bg2;
    ctx.fillRect(HEADER_W, 0, this.cssW - HEADER_W, RULER_H);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_H, this.cssW, this.cssH - RULER_H);
    ctx.clip();
    ctx.translate(0, -scrollY);
    for (const track of project.tracks) {
      const top = layout.trackTops.get(track.id) ?? 0;
      if (!isTrackVisible(top, track.height, scrollY, this.cssH)) continue;
      ctx.fillStyle = bg0;
      ctx.fillRect(HEADER_W, top, this.cssW - HEADER_W, track.height);
      ctx.strokeStyle = border;
      strokeLineH(ctx, top + track.height - 0.5, HEADER_W, this.cssW);
      drawGridForTrack(ctx, top, track.height, zoomX, scrollX, this.cssW, timeSig, bg2, border);
    }
    for (const lane of project.automation) {
      const top = layout.automationLaneTops.get(lane.id);
      if (top === undefined || !isTrackVisible(top, AUTOMATION_LANE_H, scrollY, this.cssH))
        continue;
      ctx.fillStyle = bg2;
      ctx.fillRect(0, top, this.cssW, AUTOMATION_LANE_H);
      ctx.strokeStyle = border;
      strokeLineH(ctx, top + AUTOMATION_LANE_H - 0.5, 0, this.cssW);
    }
    ctx.restore();
    drawRulerTicks(ctx, RULER_H, zoomX, scrollX, this.cssW, timeSig, fg1, fg2, border);
    ctx.strokeStyle = border;
    strokeLineH(ctx, RULER_H, 0, this.cssW);
    strokeLineV(ctx, HEADER_W, 0, this.cssH);
  }

  private renderContent(): void {
    if (this.cssW === 0 || this.cssH === 0) return;
    const ctx = this.contentCtx;
    const project = this.deps.getProject();
    const layout = this.buildCurrentLayout(project);
    const zoomX = this.deps.getZoomX();
    const scrollX = this.deps.getScrollX();
    const scrollY = this.deps.getScrollY();
    const selectedClipIds = this.deps.getSelectedClipIds();
    const missingSampleIds = this.deps.getMissingSampleIds?.() ?? EMPTY_IDS;
    const colors: TimelineContentColors = {
      selection: readCssVar("--accent-2"),
      danger: readCssVar("--danger"),
      foreground: readCssVar("--fg-0"),
      clipKindMuted: readCssVar("--canvas-clip-kind-muted"),
      waveformPlaceholder: readCssVar("--canvas-waveform-placeholder"),
      midiNote: readCssVar("--canvas-midi-note"),
      patternStep: readCssVar("--canvas-pattern-step"),
    };

    ctx.clearRect(0, 0, this.cssW, this.cssH);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_H, this.cssW, this.cssH - RULER_H);
    ctx.clip();
    ctx.translate(0, -scrollY);
    for (const track of project.tracks) {
      const top = layout.trackTops.get(track.id) ?? 0;
      if (!isTrackVisible(top, track.height, scrollY, this.cssH)) continue;
      for (const clipId of track.timelineClips) {
        const clip = project.clips[clipId];
        if (!clip) continue;
        drawClip(
          ctx,
          clip,
          track,
          top,
          zoomX,
          scrollX,
          this.cssW,
          selectedClipIds.has(clip.id),
          colors,
          project.meta.bpm,
          this.dimmedClipIds.has(clip.id),
          clip.type === "audio" && missingSampleIds.has(clip.sampleId),
        );
      }
    }
    for (const lane of project.automation) {
      const top = layout.automationLaneTops.get(lane.id);
      if (top === undefined || lane.points.length === 0) continue;
      const values = lane.points.map((point) => point.value);
      const min = Math.min(...values);
      const max = Math.max(...values);
      const span = Math.max(0.000001, max - min);
      const toY = (value: number) =>
        top + 8 + (1 - (value - min) / span) * (AUTOMATION_LANE_H - 16);
      ctx.beginPath();
      const startBeat = Math.max(0, xToBeat(HEADER_W, zoomX, scrollX));
      const endBeat = xToBeat(this.cssW, zoomX, scrollX);
      const sampleCount = Math.max(2, Math.ceil((this.cssW - HEADER_W) / 12));
      for (let index = 0; index <= sampleCount; index += 1) {
        const beat = startBeat + (endBeat - startBeat) * (index / sampleCount);
        const value = evaluateAutomationAt(lane.points, beat);
        if (value === undefined) continue;
        const x = beatToX(beat, zoomX, scrollX);
        const y = toY(value);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = colors.selection;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = colors.foreground;
      for (const point of lane.points) {
        const x = beatToX(point.beat, zoomX, scrollX);
        if (x < HEADER_W - 6 || x > this.cssW + 6) continue;
        ctx.beginPath();
        ctx.arc(x, toY(point.value), 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private renderOverlay(): void {
    if (this.cssW === 0 || this.cssH === 0) return;
    const ctx = this.overlayCtx;
    const zoomX = this.deps.getZoomX();
    const scrollX = this.deps.getScrollX();
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    const loop = this.deps.getLoop();
    if (loop.enabled) {
      const x0 = beatToX(loop.startBeat, zoomX, scrollX);
      const x1 = beatToX(loop.endBeat, zoomX, scrollX);
      const left = Math.max(HEADER_W, x0);
      const right = Math.min(this.cssW, x1);
      if (right > left) {
        ctx.fillStyle = readCssVar("--canvas-loop-overlay");
        ctx.fillRect(left, 0, right - left, RULER_H);
      }
    }
    this.renderDropOverlay(ctx, zoomX, scrollX);
    this.renderDragOverlay(ctx, zoomX, scrollX);
    this.renderAccessibilityFocus(ctx, zoomX, scrollX);

    const x = beatToX(this.positionBeat, zoomX, scrollX);
    if (x < HEADER_W - 1 || x > this.cssW) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(HEADER_W, 0, this.cssW - HEADER_W, this.cssH);
    ctx.clip();
    ctx.strokeStyle = readCssVar("--accent");
    ctx.lineWidth = 1.5;
    strokeLineV(ctx, x, 0, this.cssH);
    ctx.restore();
  }

  private renderDragOverlay(ctx: CanvasRenderingContext2D, zoomX: number, scrollX: number): void {
    const overlay = this.dragOverlay;
    if (!overlay) return;
    for (const ghost of overlay.ghosts ?? []) {
      this.renderGhost(ctx, ghost, zoomX, scrollX);
    }
    if (overlay.marquee) {
      const { startX, startY, endX, endY } = overlay.marquee;
      const left = Math.max(HEADER_W, Math.min(startX, endX));
      const top = Math.max(RULER_H, Math.min(startY, endY));
      const width = Math.max(0, Math.max(startX, endX) - left);
      const height = Math.max(0, Math.max(startY, endY) - top);
      ctx.fillStyle = readCssVar("--canvas-accent-overlay");
      ctx.strokeStyle = readCssVar("--accent-2");
      ctx.setLineDash([4, 3]);
      ctx.fillRect(left, top, width, height);
      ctx.strokeRect(left + 0.5, top + 0.5, Math.max(0, width - 1), Math.max(0, height - 1));
      ctx.setLineDash([]);
    }
    if (overlay.snapBeat !== undefined) {
      const snapX = beatToX(overlay.snapBeat, zoomX, scrollX);
      if (snapX >= HEADER_W && snapX <= this.cssW) {
        ctx.strokeStyle = readCssVar("--accent-2");
        strokeLineV(ctx, snapX, RULER_H, this.cssH);
      }
    }
  }

  private renderDropOverlay(ctx: CanvasRenderingContext2D, zoomX: number, scrollX: number): void {
    const overlay = this.dropOverlay;
    if (!overlay) return;
    this.renderGhost(ctx, overlay, zoomX, scrollX, overlay.fullTrack ?? false);
  }

  private renderAccessibilityFocus(
    ctx: CanvasRenderingContext2D,
    zoomX: number,
    scrollX: number,
  ): void {
    const focus = this.accessibilityFocus;
    if (!focus) return;
    const project = this.deps.getProject();
    const track = project.tracks.find((candidate) => candidate.id === focus.trackId);
    if (!track) return;
    const trackTop =
      (this.buildCurrentLayout(project).trackTops.get(track.id) ?? RULER_H) -
      this.deps.getScrollY();
    let left = HEADER_W + 2;
    let width = Math.max(0, this.cssW - HEADER_W - 4);
    let top = trackTop + 2;
    let height = Math.max(0, track.height - 4);
    if (focus.clipId) {
      const clip = project.clips[focus.clipId];
      if (!clip) return;
      const startX = beatToX(clip.startBeat, zoomX, scrollX);
      const endX = beatToX(clip.startBeat + clip.lengthBeats, zoomX, scrollX);
      left = Math.max(HEADER_W + 2, startX + 2);
      width = Math.max(0, Math.min(this.cssW - 2, endX - 2) - left);
      top = trackTop + 5;
      height = Math.max(0, track.height - 10);
    }
    if (width <= 0 || height <= 0 || top >= this.cssH || top + height <= RULER_H) return;
    ctx.save();
    ctx.strokeStyle = readCssVar("--focus-ring");
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    ctx.strokeRect(left, top, width, height);
    ctx.restore();
  }

  private renderGhost(
    ctx: CanvasRenderingContext2D,
    overlay: TimelineGhostOverlay,
    zoomX: number,
    scrollX: number,
    fullTrack = false,
  ): void {
    const project = this.deps.getProject();
    const track = project.tracks.find((candidate) => candidate.id === overlay.trackId);
    if (!track) return;
    const layout = this.buildCurrentLayout(project);
    const top = (layout.trackTops.get(track.id) ?? RULER_H) - this.deps.getScrollY();
    const x0 = fullTrack ? HEADER_W : beatToX(overlay.startBeat, zoomX, scrollX);
    const x1 = fullTrack
      ? this.cssW
      : beatToX(overlay.startBeat + overlay.lengthBeats, zoomX, scrollX);
    const left = Math.max(HEADER_W, x0);
    const right = Math.min(this.cssW, x1);
    if (right > left) {
      ctx.fillStyle = overlay.invalid
        ? readCssVar("--canvas-danger-overlay")
        : (overlay.color ?? readCssVar("--canvas-ghost"));
      ctx.strokeStyle = overlay.invalid
        ? readCssVar("--danger")
        : readCssVar("--accent-2");
      ctx.lineWidth = 1;
      ctx.fillRect(left, top + 4, right - left, track.height - 8);
      ctx.strokeRect(left + 0.5, top + 4.5, right - left - 1, track.height - 9);
    }
  }

  private buildCurrentLayout(project: Project) {
    return buildLayout(project, this.deps.getExpandedAutomationLaneIds?.() ?? EMPTY_IDS);
  }
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

const EMPTY_IDS = new Set<string>();

function get2dContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d context unavailable");
  return ctx;
}

function isTrackVisible(top: number, height: number, scrollY: number, cssH: number): boolean {
  return top + height >= scrollY + RULER_H && top <= scrollY + cssH;
}

function beatsPerBar(timeSig: [number, number]): number {
  return timeSig[0];
}

function drawGridForTrack(
  ctx: CanvasRenderingContext2D,
  top: number,
  height: number,
  zoomX: number,
  scrollX: number,
  cssW: number,
  timeSig: [number, number],
  beatColor: string,
  barColor: string,
): void {
  const barLength = beatsPerBar(timeSig);
  const startBeat = Math.max(0, Math.floor(scrollX / zoomX));
  const endBeat = Math.ceil((scrollX + cssW - HEADER_W) / zoomX) + 1;
  ctx.lineWidth = 1;
  for (let beat = startBeat; beat <= endBeat; beat += 1) {
    const x = beatToX(beat, zoomX, scrollX);
    if (x < HEADER_W) continue;
    ctx.strokeStyle = beat % barLength === 0 ? barColor : beatColor;
    strokeLineV(ctx, x, top, top + height);
  }
}

function drawRulerTicks(
  ctx: CanvasRenderingContext2D,
  rulerH: number,
  zoomX: number,
  scrollX: number,
  cssW: number,
  timeSig: [number, number],
  fg1: string,
  fg2: string,
  border: string,
): void {
  const barLength = beatsPerBar(timeSig);
  const startBeat = Math.max(0, Math.floor(scrollX / zoomX));
  const endBeat = Math.ceil((scrollX + cssW - HEADER_W) / zoomX) + 1;
  ctx.font = "10px Inter, system-ui";
  ctx.textBaseline = "middle";
  for (let beat = startBeat; beat <= endBeat; beat += 1) {
    const x = beatToX(beat, zoomX, scrollX);
    if (x < HEADER_W) continue;
    const isBar = beat % barLength === 0;
    if (isBar) {
      ctx.strokeStyle = border;
      strokeLineV(ctx, x, 0, rulerH);
      ctx.fillStyle = fg1;
      ctx.fillText(`${beatsToBarPos(beat, timeSig).bar}`, x + 4, rulerH / 2);
    } else if (zoomX > 60) {
      ctx.fillStyle = fg2;
      ctx.fillText(`.${(beat % barLength) + 1}`, x + 2, rulerH / 2);
    }
  }
}

function drawClip(
  ctx: CanvasRenderingContext2D,
  clip: Clip,
  track: Track,
  trackTop: number,
  zoomX: number,
  scrollX: number,
  viewportWidth: number,
  selected: boolean,
  colors: TimelineContentColors,
  bpm: number,
  dimmed: boolean,
  missingSample: boolean,
): void {
  const x0 = beatToX(clip.startBeat, zoomX, scrollX);
  const x1 = beatToX(clip.startBeat + clip.lengthBeats, zoomX, scrollX);
  if (x1 < HEADER_W || x0 > viewportWidth) return;
  const width = Math.max(2, x1 - x0);
  const padding = 4;
  const y = trackTop + padding;
  const height = track.height - padding * 2;
  const visibleLeft = Math.max(HEADER_W, x0);
  const visibleWidth = Math.max(0, Math.min(viewportWidth, x1) - visibleLeft);
  if (visibleWidth <= 0 || height <= 0) return;

  ctx.save();
  if (dimmed) ctx.globalAlpha = 0.35;
  ctx.beginPath();
  ctx.rect(visibleLeft, y, visibleWidth, height);
  ctx.clip();
  ctx.fillStyle = `${track.color}55`;
  ctx.fillRect(x0, y, width, height);
  ctx.strokeStyle = selected ? colors.selection : track.color;
  ctx.lineWidth = selected ? 2 : 1;
  ctx.strokeRect(x0 + 0.5, y + 0.5, width - 1, height - 1);
  ctx.fillStyle = track.color;
  ctx.fillRect(x0, y, width, 12);
  ctx.fillStyle = colors.foreground;
  ctx.font = "10px Inter, system-ui";
  ctx.textBaseline = "middle";
  ctx.fillText(clip.name, x0 + 4, y + 6);

  if (clip.type === "audio" && missingSample) {
    drawMissingSampleOverlay(
      ctx,
      { x: x0, y: y + 12, width, height: height - 12 },
      colors.danger,
      colors.foreground,
    );
  } else if (clip.type === "audio") {
    drawAudioWaveform(
      ctx,
      clip,
      x0,
      y + 14,
      width,
      height - 18,
      zoomX,
      bpm,
      colors.waveformPlaceholder,
    );
  } else if (clip.type === "midi") {
    drawMidiNotes(ctx, clip, x0, y + 14, width, height - 18, colors.midiNote);
  } else {
    drawPatternDots(ctx, clip, x0, y + 14, width, height - 18, colors.patternStep);
  }
  ctx.fillStyle = missingSample ? colors.danger : colors.clipKindMuted;
  ctx.font = "9px Inter, system-ui";
  ctx.fillText(missingSample ? MISSING_SAMPLE_LABEL : clip.type, x0 + 4, y + height - 8);
  ctx.restore();
}

function drawAudioWaveform(
  ctx: CanvasRenderingContext2D,
  clip: import("@/model/clip").AudioClip,
  x: number,
  y: number,
  width: number,
  height: number,
  zoomX: number,
  bpm: number,
  placeholderColor: string,
): void {
  if (!clip.sampleId || height <= 0) return;
  const peaks = getPeaksSync(clip.sampleId);
  if (!peaks) {
    void preloadPeaks(clip.sampleId);
    ctx.fillStyle = placeholderColor;
    ctx.fillRect(x, y + height / 2 - 1, width, 2);
    return;
  }
  const range = getVisibleWaveformRange(clip, bpm, peaks.duration);
  if (!range) return;
  const timelinePixelsPerSecond = zoomX * (bpm / 60);
  const cached = waveformCanvasCache.get(
    clip.sampleId,
    peaks,
    timelinePixelsPerSecond / range.playbackRate,
    height,
  );
  if (!cached) return;

  const sourceX = (range.sourceOffsetSeconds / cached.durationSeconds) * cached.width;
  const sourceWidth = (range.sourceDurationSeconds / cached.durationSeconds) * cached.width;
  const destinationWidth = Math.min(width, range.audibleDurationSeconds * timelinePixelsPerSecond);
  if (sourceWidth <= 0 || destinationWidth <= 0) return;
  ctx.drawImage(
    cached.canvas,
    sourceX,
    0,
    sourceWidth,
    cached.height,
    x,
    y,
    destinationWidth,
    height,
  );
}

function drawMidiNotes(
  ctx: CanvasRenderingContext2D,
  clip: import("@/model/clip").MidiClip,
  x: number,
  y: number,
  width: number,
  height: number,
  noteColor: string,
): void {
  if (clip.notes.length === 0) return;
  let low = 127;
  let high = 0;
  for (const note of clip.notes) {
    if (note.pitch < low) low = note.pitch;
    if (note.pitch > high) high = note.pitch;
  }
  const range = Math.max(1, high - low + 1);
  ctx.fillStyle = noteColor;
  for (const note of clip.notes) {
    const noteX = x + (note.startBeat / clip.lengthBeats) * width;
    const noteWidth = Math.max(1, (note.lengthBeats / clip.lengthBeats) * width);
    const noteY = y + (1 - (note.pitch - low + 1) / range) * (height - 2);
    ctx.fillRect(noteX, noteY, noteWidth, 2);
  }
}

function drawPatternDots(
  ctx: CanvasRenderingContext2D,
  clip: import("@/model/clip").PatternClip,
  x: number,
  y: number,
  width: number,
  height: number,
  stepColor: string,
): void {
  const rows = clip.steps.length;
  if (rows === 0) return;
  const cellHeight = height / rows;
  ctx.fillStyle = stepColor;
  for (let rowIndex = 0; rowIndex < rows; rowIndex += 1) {
    const row = clip.steps[rowIndex];
    if (!row) continue;
    for (let step = 0; step < row.length; step += 1) {
      const cell = row[step];
      if (!cell?.on) continue;
      const cellX = x + (step / row.length) * width + 1;
      const cellWidth = Math.max(1, width / row.length - 2);
      ctx.fillRect(cellX, y + rowIndex * cellHeight + cellHeight / 2, cellWidth, 1.5);
    }
  }
}

export { HEADER_W, RULER_H };
export { buildLayout, beatToX, xToBeat, getTrackAtY } from "./timelineGeom";
