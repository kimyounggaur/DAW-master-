import type { MidiClip } from "@/model/clip";
import type { Note } from "@/model/note";
import type { Pitch, Scale } from "@/model/project";
import { setupHiDPI, clear, strokeLineV, strokeLineH, readCssVar } from "@/lib/canvas";
import { t } from "@/i18n";
import { isMotionFrameDue, prefersReducedMotion } from "@/ui/common/motionPreference";
import { isPitchInScale, selectedNoteIdsInRect } from "./noteEditing";

export interface PianoRollDeps {
  getClip: () => MidiClip | null;
  getKey: () => { tonic: Pitch; scale: Scale };
  getZoomX: () => number;
  getPositionBeats: () => number;
  subscribePosition: (listener: (beat: number) => void) => () => void;
  getClipStartBeat: () => number;
  getSelectedNoteIds: () => ReadonlySet<string>;
}

export const KEY_W = 60;
export const NOTE_H = 12;
export const TOP_PAD = 0;
export const NUM_PITCHES = 96;
export const VELOCITY_LANE_H = 44;

const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

export type PrHit =
  | { kind: "empty"; pitch: number; beat: number }
  | { kind: "key"; pitch: number }
  | { kind: "note"; noteId: string; handle: "left" | "body" | "right" }
  | { kind: "velocity"; noteId: string }
  | { kind: "velocity-empty"; beat: number }
  | { kind: "outside" };

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class PianoRollCanvas {
  private contentCtx: CanvasRenderingContext2D;
  private overlayCtx: CanvasRenderingContext2D;
  private cssW = 0;
  private cssH = 0;
  private contentDirty = true;
  private overlayDirty = true;
  private rafId: number | null = null;
  private lastMotionFrameMs: number | null = null;
  private unsubPosition: (() => void) | null = null;
  private positionBeat: number;
  private marquee: CanvasRect | null = null;
  private previewPitch: number | null = null;
  private focusedNoteId: string | null = null;
  scrollX = 0;
  scrollY = NOTE_H * 32;

  constructor(
    private contentCanvas: HTMLCanvasElement,
    private overlayCanvas: HTMLCanvasElement,
    private deps: PianoRollDeps,
  ) {
    this.contentCtx = contentCanvas.getContext("2d")!;
    this.overlayCtx = overlayCanvas.getContext("2d")!;
    this.positionBeat = deps.getPositionBeats();
    this.resize();
    this.unsubPosition = deps.subscribePosition((beat) => {
      this.positionBeat = beat;
      const frameMs = performance.now();
      if (!isMotionFrameDue(prefersReducedMotion(), this.lastMotionFrameMs, frameMs)) return;
      this.lastMotionFrameMs = frameMs;
      this.overlayDirty = true;
      this.requestFrame();
    });
    this.requestFrame();
  }

  resize(): void {
    const rect =
      this.contentCanvas.parentElement?.getBoundingClientRect() ??
      this.contentCanvas.getBoundingClientRect();
    if (rect.width === this.cssW && rect.height === this.cssH) return;
    this.cssW = rect.width;
    this.cssH = rect.height;
    this.contentCtx = setupHiDPI(this.contentCanvas, this.cssW, this.cssH);
    this.overlayCtx = setupHiDPI(this.overlayCanvas, this.cssW, this.cssH);
    this.clampScroll();
    this.contentDirty = true;
    this.overlayDirty = true;
    this.requestFrame();
  }

  invalidate(): void {
    this.clampScroll();
    this.contentDirty = true;
    this.overlayDirty = true;
    this.requestFrame();
  }

  destroy(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.unsubPosition?.();
    this.unsubPosition = null;
  }

  setMarquee(rect: CanvasRect | null): void {
    this.marquee = rect;
    this.overlayDirty = true;
    this.requestFrame();
  }

  setPreviewPitch(pitch: number | null): void {
    if (this.previewPitch === pitch) return;
    this.previewPitch = pitch;
    this.overlayDirty = true;
    this.requestFrame();
  }

  setAccessibilityFocus(noteId: string | null): void {
    if (this.focusedNoteId === noteId) return;
    this.focusedNoteId = noteId;
    this.overlayDirty = true;
    this.requestFrame();
  }

  getZoomX(): number {
    return this.deps.getZoomX();
  }

  hitTest(x: number, y: number): PrHit {
    const clip = this.deps.getClip();
    const velocityY = this.velocityLaneY();
    if (y >= velocityY) {
      if (x < KEY_W) return { kind: "outside" };
      let closest: { id: string; distance: number } | null = null;
      for (const note of clip?.notes ?? []) {
        const distance = Math.abs(x - this.beatToX(note.startBeat));
        if (distance <= 7 && (!closest || distance < closest.distance)) {
          closest = { id: note.id, distance };
        }
      }
      return closest
        ? { kind: "velocity", noteId: closest.id }
        : { kind: "velocity-empty", beat: this.xToBeat(x) };
    }

    const pitchIdx = Math.floor((y + this.scrollY - TOP_PAD) / NOTE_H);
    const pitch = NUM_PITCHES - 1 - pitchIdx;
    if (pitch < 0 || pitch >= NUM_PITCHES) return { kind: "outside" };
    if (x < KEY_W) return { kind: "key", pitch };
    const beat = this.xToBeat(x);
    if (clip) {
      for (let index = clip.notes.length - 1; index >= 0; index -= 1) {
        const note = clip.notes[index];
        if (!note || note.pitch !== pitch) continue;
        if (beat < note.startBeat || beat > note.startBeat + note.lengthBeats) continue;
        const rect = this.noteRect(note);
        const handle = x < rect.x + 5 ? "left" : x > rect.x + rect.width - 5 ? "right" : "body";
        return { kind: "note", noteId: note.id, handle };
      }
    }
    return { kind: "empty", pitch, beat };
  }

  noteRect(note: Note): CanvasRect {
    return {
      x: this.beatToX(note.startBeat),
      y: this.pitchToY(note.pitch),
      width: Math.max(2, note.lengthBeats * this.deps.getZoomX()),
      height: NOTE_H - 1,
    };
  }

  notesInRect(rect: CanvasRect): string[] {
    const clip = this.deps.getClip();
    if (!clip) return [];
    return selectedNoteIdsInRect(clip.notes, (note) => this.noteRect(note), rect);
  }

  pitchToY(pitch: number): number {
    const pitchIdx = NUM_PITCHES - 1 - pitch;
    return TOP_PAD + pitchIdx * NOTE_H - this.scrollY;
  }

  beatToX(beat: number): number {
    return KEY_W + beat * this.deps.getZoomX() - this.scrollX;
  }

  xToBeat(x: number): number {
    return (x - KEY_W + this.scrollX) / this.deps.getZoomX();
  }

  scrollBy(dx: number, dy: number): void {
    this.scrollX += dx;
    this.scrollY += dy;
    this.clampScroll();
    this.invalidate();
  }

  scrollToPitch(pitch: number): void {
    const y = (NUM_PITCHES - 1 - pitch) * NOTE_H;
    this.scrollY = y - Math.max(0, this.velocityLaneY()) / 2;
    this.clampScroll();
    this.invalidate();
  }

  private velocityLaneY(): number {
    return Math.max(0, this.cssH - VELOCITY_LANE_H);
  }

  private clampScroll(): void {
    const zoom = this.deps.getZoomX();
    const beats = this.deps.getClip()?.lengthBeats ?? 0;
    const maxScrollX = Math.max(0, beats * zoom - Math.max(0, this.cssW - KEY_W) + zoom * 2);
    const noteViewportH = Math.max(NOTE_H, this.cssH - VELOCITY_LANE_H);
    const maxScrollY = Math.max(0, NUM_PITCHES * NOTE_H - noteViewportH);
    this.scrollX = Math.max(0, Math.min(maxScrollX, this.scrollX));
    this.scrollY = Math.max(0, Math.min(maxScrollY, this.scrollY));
  }

  private requestFrame(): void {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(this.flushFrame);
  }

  private flushFrame = (): void => {
    this.rafId = null;
    if (this.contentDirty) {
      this.renderContent();
      this.contentDirty = false;
    }
    if (this.overlayDirty) {
      this.renderOverlay();
      this.overlayDirty = false;
    }
  };

  private renderOverlay(): void {
    const ctx = this.overlayCtx;
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    if (this.previewPitch !== null) {
      const y = this.pitchToY(this.previewPitch);
      ctx.fillStyle = readCssVar("--canvas-accent-overlay-strong");
      ctx.fillRect(0, y, KEY_W, NOTE_H - 1);
    }

    const clip = this.deps.getClip();
    if (clip) {
      const localBeat = this.positionBeat - this.deps.getClipStartBeat();
      if (localBeat >= 0 && localBeat <= clip.lengthBeats) {
        const x = this.beatToX(localBeat);
        ctx.save();
        ctx.beginPath();
        ctx.rect(KEY_W, 0, Math.max(0, this.cssW - KEY_W), this.cssH);
        ctx.clip();
        ctx.strokeStyle = readCssVar("--accent");
        ctx.lineWidth = 1.2;
        strokeLineV(ctx, x, 0, this.cssH);
        ctx.restore();
      }
    }

    if (this.marquee) {
      ctx.fillStyle = readCssVar("--canvas-accent-overlay");
      ctx.strokeStyle = readCssVar("--accent-2");
      ctx.setLineDash([4, 3]);
      ctx.fillRect(this.marquee.x, this.marquee.y, this.marquee.width, this.marquee.height);
      ctx.strokeRect(
        this.marquee.x + 0.5,
        this.marquee.y + 0.5,
        Math.max(0, this.marquee.width - 1),
        Math.max(0, this.marquee.height - 1),
      );
      ctx.setLineDash([]);
    }

    if (clip && this.focusedNoteId) {
      const note = clip.notes.find((candidate) => candidate.id === this.focusedNoteId);
      if (note) {
        const rect = this.noteRect(note);
        ctx.save();
        ctx.strokeStyle = readCssVar("--focus-ring");
        ctx.lineWidth = 2;
        ctx.setLineDash([3, 2]);
        ctx.strokeRect(
          rect.x - 2,
          rect.y - 2,
          Math.max(4, rect.width + 4),
          Math.max(4, rect.height + 4),
        );
        ctx.restore();
      }
    }
  }

  private renderContent(): void {
    if (this.cssW === 0 || this.cssH === 0) return;
    const ctx = this.contentCtx;
    const clip = this.deps.getClip();
    const key = this.deps.getKey();
    const selected = this.deps.getSelectedNoteIds();
    const bg0 = readCssVar("--bg-0");
    const bg1 = readCssVar("--bg-1");
    const bg2 = readCssVar("--bg-2");
    const fg1 = readCssVar("--fg-1");
    const border = readCssVar("--border");
    const accent = readCssVar("--accent");
    const accent2 = readCssVar("--accent-2");
    const danger = readCssVar("--danger");
    const keyNaturalInScale = readCssVar("--canvas-key-natural-in-scale");
    const keyBlack = readCssVar("--canvas-key-black");
    const keyWhite = readCssVar("--canvas-key-white");
    const keyBorder = readCssVar("--canvas-key-border");
    const subtleGrid = readCssVar("--canvas-grid-subtle");
    const overlayScrim = readCssVar("--canvas-overlay-scrim");
    const selectedNoteBorder = readCssVar("--canvas-note-selected-border");
    const velocityY = this.velocityLaneY();

    clear(ctx, this.cssW, this.cssH, bg0);

    for (let pitch = 0; pitch < NUM_PITCHES; pitch += 1) {
      const y = this.pitchToY(pitch);
      if (y > velocityY || y + NOTE_H < 0) continue;
      const pitchMod = pitch % 12;
      const isBlack = BLACK_KEYS.has(pitchMod);
      const inScale = isPitchInScale(pitch, key);
      ctx.fillStyle = isBlack ? bg1 : bg0;
      if (inScale) ctx.fillStyle = isBlack ? bg2 : keyNaturalInScale;
      ctx.fillRect(KEY_W, y, this.cssW - KEY_W, NOTE_H);
      ctx.strokeStyle = border;
      strokeLineH(ctx, y + NOTE_H - 0.5, KEY_W, this.cssW);

      ctx.fillStyle = isBlack ? keyBlack : keyWhite;
      ctx.fillRect(0, y, KEY_W, NOTE_H);
      ctx.strokeStyle = keyBorder;
      strokeLineH(ctx, y + NOTE_H - 0.5, 0, KEY_W);
      if (pitchMod === 0) {
        const octave = Math.floor(pitch / 12) - 1;
        ctx.fillStyle = isBlack ? keyWhite : keyBlack;
        ctx.font = "10px Inter, system-ui";
        ctx.textBaseline = "middle";
        ctx.fillText(`C${octave}`, 4, y + NOTE_H / 2);
      }
    }

    if (clip) {
      const zoom = this.deps.getZoomX();
      const firstBeat = Math.max(0, Math.floor(this.scrollX / zoom));
      const lastBeat = Math.min(
        Math.ceil(clip.lengthBeats),
        Math.ceil((this.scrollX + this.cssW - KEY_W) / zoom),
      );
      for (let beat = firstBeat; beat <= lastBeat; beat += 1) {
        const x = this.beatToX(beat);
        ctx.strokeStyle = beat % 4 === 0 ? border : subtleGrid;
        strokeLineV(ctx, x, 0, velocityY);
      }

      for (const note of clip.notes) {
        const rect = this.noteRect(note);
        if (
          rect.x + rect.width < KEY_W ||
          rect.x > this.cssW ||
          rect.y + rect.height < 0 ||
          rect.y > velocityY
        ) {
          continue;
        }
        drawNote(
          ctx,
          rect,
          accent,
          accent2,
          danger,
          selected.has(note.id),
          isPitchInScale(note.pitch, key),
          selectedNoteBorder,
          overlayScrim,
        );
      }
    }

    ctx.strokeStyle = border;
    strokeLineV(ctx, KEY_W, 0, this.cssH);

    if (clip && this.cssH > VELOCITY_LANE_H + NOTE_H) {
      ctx.fillStyle = overlayScrim;
      ctx.fillRect(KEY_W, velocityY, this.cssW - KEY_W, VELOCITY_LANE_H);
      ctx.strokeStyle = border;
      strokeLineH(ctx, velocityY, KEY_W, this.cssW);
      ctx.fillStyle = fg1;
      ctx.font = "9px Inter, system-ui";
      ctx.fillText(t("sequencer.velocity"), KEY_W + 4, velocityY + 9);

      for (const note of clip.notes) {
        const x = this.beatToX(note.startBeat);
        if (x < KEY_W - 3 || x > this.cssW + 3) continue;
        const height = Math.max(2, note.velocity * (VELOCITY_LANE_H - 6));
        ctx.fillStyle = selected.has(note.id) ? accent : accent2;
        ctx.fillRect(x - 2, velocityY + VELOCITY_LANE_H - height, 5, height);
      }
    }
  }
}

function drawNote(
  ctx: CanvasRenderingContext2D,
  rect: CanvasRect,
  baseColor: string,
  selectedColor: string,
  warningColor: string,
  selected: boolean,
  inScale: boolean,
  selectedBorderColor: string,
  normalBorderColor: string,
): void {
  ctx.fillStyle = selected ? selectedColor : baseColor;
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  ctx.strokeStyle = !inScale ? warningColor : selected ? selectedBorderColor : normalBorderColor;
  ctx.lineWidth = !inScale ? 1.5 : 1;
  ctx.strokeRect(
    rect.x + 0.5,
    rect.y + 0.5,
    Math.max(0, rect.width - 1),
    Math.max(0, rect.height - 1),
  );
  ctx.lineWidth = 1;
  if (!inScale && rect.width >= 6) {
    ctx.fillStyle = warningColor;
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x + 6, rect.y);
    ctx.lineTo(rect.x, rect.y + 6);
    ctx.closePath();
    ctx.fill();
  }
}
