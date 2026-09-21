import type { Clip, ClipType } from "@/model/clip";
import type { Project } from "@/model/project";
import type { TrackType } from "@/model/track";
import { snapBeat } from "@/model/time";
import { getPositionBeats, seek } from "@/audio/positionBus";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore, type SnapValue } from "@/state/uiStore";
import { t } from "@/i18n";
import type { TimelineCanvas, HitResult, TimelineGhostOverlay } from "./TimelineCanvas";
import { buildLayout, HEADER_W, RULER_H, xToBeat } from "./timelineGeom";
import {
  draggedScroll,
  resolveTimelinePinch,
  type GesturePoint,
  type TimelinePinchStart,
} from "@/ui/common/pointerGestures";

interface DragOpts {
  onContextMenu: (event: MouseEvent | PointerEvent, hit: HitResult) => void;
  focusTarget?: HTMLElement | null;
}

export interface DragClipSnapshot {
  readonly clipId: string;
  readonly type: ClipType;
  readonly trackId: string;
  readonly startBeat: number;
  readonly lengthBeats: number;
  readonly offsetBeats: number;
  readonly playbackRate: number;
}

export type ClipPlacement = DragClipSnapshot;

export interface PlacementResult {
  readonly placements: readonly ClipPlacement[];
  readonly valid: boolean;
}

export interface SnapResult {
  readonly deltaBeats: number;
  readonly snapGuideBeat?: number;
}

export interface ResizePreview {
  readonly startBeat: number;
  readonly lengthBeats: number;
  readonly offsetBeats: number;
  readonly snapGuideBeat?: number;
}

interface PointerBase {
  pointerId: number;
}

type DragState =
  | { kind: "idle" }
  | (PointerBase & {
      kind: "pressed";
      startX: number;
      startY: number;
      hit: HitResult;
      pointerType: string;
      additive: boolean;
      toggle: boolean;
      duplicate: boolean;
      createRequested: boolean;
      startScrollX: number;
      startScrollY: number;
      longPressReady: boolean;
      longPressTimer: number | null;
    })
  | (PointerBase & { kind: "scrubbing" })
  | (PointerBase & {
      kind: "panning";
      startX: number;
      startY: number;
      startScrollX: number;
      startScrollY: number;
    })
  | (PointerBase & {
      kind: "moving";
      startX: number;
      startY: number;
      anchorClipId: string;
      snapshots: readonly DragClipSnapshot[];
      duplicate: boolean;
      placements: readonly ClipPlacement[];
      valid: boolean;
    })
  | (PointerBase & {
      kind: "resizing";
      side: "left" | "right";
      snapshot: DragClipSnapshot;
      preview: ResizePreview;
    })
  | (PointerBase & {
      kind: "marquee";
      startX: number;
      startY: number;
      currentX: number;
      currentY: number;
      additive: boolean;
      startTrackId: string | null;
    })
  | (PointerBase & {
      kind: "creating";
      trackId: string;
      clipType: ClipType;
      startBeat: number;
      previewStartBeat: number;
      previewLengthBeats: number;
    });

const DRAG_THRESHOLD_PX = 4;
const MAGNET_THRESHOLD_PX = 6;
const MOUSE_HANDLE_RADIUS_PX = 5;
const TOUCH_HANDLE_RADIUS_PX = 12;
const TOUCH_LONG_PRESS_MS = 450;
const TOUCH_PAN_THRESHOLD_PX = 8;
export const MIN_CLIP_LENGTH_BEATS = 0.25;

interface PinchGesture {
  pointerIds: readonly [number, number];
  start: TimelinePinchStart;
}

export function isClipTrackCompatible(clipType: ClipType, trackType: TrackType): boolean {
  if (clipType === "audio") return trackType === "audio";
  if (clipType === "pattern") return trackType === "drum";
  return trackType === "instrument";
}

export function clipTypeForTrack(trackType: TrackType): ClipType | null {
  if (trackType === "audio") return "audio";
  if (trackType === "drum") return "pattern";
  if (trackType === "instrument") return "midi";
  return null;
}

export function mapClipPlacements(
  project: Project,
  snapshots: readonly DragClipSnapshot[],
  anchorClipId: string,
  targetTrackId: string | null,
  beatDelta: number,
): PlacementResult {
  const anchor = snapshots.find((snapshot) => snapshot.clipId === anchorClipId);
  const sourceIndex = anchor
    ? project.tracks.findIndex((track) => track.id === anchor.trackId)
    : -1;
  const targetIndex = targetTrackId
    ? project.tracks.findIndex((track) => track.id === targetTrackId)
    : -1;
  const trackDelta = sourceIndex >= 0 && targetIndex >= 0 ? targetIndex - sourceIndex : 0;
  let valid = sourceIndex >= 0 && targetIndex >= 0;

  const placements = snapshots.map((snapshot) => {
    const snapshotTrackIndex = project.tracks.findIndex((track) => track.id === snapshot.trackId);
    const destination = project.tracks[snapshotTrackIndex + trackDelta];
    if (!destination || !isClipTrackCompatible(snapshot.type, destination.type)) valid = false;
    return {
      ...snapshot,
      trackId: destination?.id ?? snapshot.trackId,
      startBeat: Math.max(0, snapshot.startBeat + beatDelta),
    };
  });
  return { placements, valid };
}

export function resolveMoveSnap(
  project: Project,
  snapshots: readonly DragClipSnapshot[],
  rawDeltaBeats: number,
  zoomX: number,
  snap: SnapValue,
  disabled: boolean,
): SnapResult {
  if (snapshots.length === 0) return { deltaBeats: rawDeltaBeats };
  const minimumStart = Math.min(...snapshots.map((snapshot) => snapshot.startBeat));
  const clampedRawDelta = Math.max(-minimumStart, rawDeltaBeats);
  if (disabled) return { deltaBeats: clampedRawDelta };

  const ignored = new Set(snapshots.map((snapshot) => snapshot.clipId));
  const magnet = findClosestMagneticDelta(
    project,
    snapshots.flatMap((snapshot) => [
      snapshot.startBeat + clampedRawDelta,
      snapshot.startBeat + snapshot.lengthBeats + clampedRawDelta,
    ]),
    ignored,
    zoomX,
  );
  if (magnet) {
    const deltaBeats = Math.max(-minimumStart, clampedRawDelta + magnet.adjustment);
    return { deltaBeats, snapGuideBeat: magnet.guideBeat };
  }

  const anchor = snapshots[0];
  if (!anchor) return { deltaBeats: clampedRawDelta };
  const snappedStart = snapBeat(anchor.startBeat + clampedRawDelta, snap, project.meta.timeSig);
  return {
    deltaBeats: Math.max(-minimumStart, snappedStart - anchor.startBeat),
    snapGuideBeat: snappedStart,
  };
}

export function resolveResizePreview(
  project: Project,
  snapshot: DragClipSnapshot,
  side: "left" | "right",
  rawEdgeBeat: number,
  zoomX: number,
  snap: SnapValue,
  disabled: boolean,
): ResizePreview {
  const snapped = resolveEdgeBeat(project, snapshot.clipId, rawEdgeBeat, zoomX, snap, disabled);
  if (side === "right") {
    const endBeat = Math.max(snapshot.startBeat + MIN_CLIP_LENGTH_BEATS, snapped.beat);
    return {
      startBeat: snapshot.startBeat,
      lengthBeats: endBeat - snapshot.startBeat,
      offsetBeats: snapshot.offsetBeats,
      ...(endBeat === snapped.beat && snapped.snapGuideBeat !== undefined
        ? { snapGuideBeat: snapped.snapGuideBeat }
        : {}),
    };
  }

  const originalEnd = snapshot.startBeat + snapshot.lengthBeats;
  const minimumStart =
    snapshot.type === "audio"
      ? Math.max(0, snapshot.startBeat - snapshot.offsetBeats / snapshot.playbackRate)
      : 0;
  const startBeat = Math.max(
    minimumStart,
    Math.min(originalEnd - MIN_CLIP_LENGTH_BEATS, snapped.beat),
  );
  return {
    startBeat,
    lengthBeats: originalEnd - startBeat,
    offsetBeats:
      snapshot.type === "audio"
        ? Math.max(
            0,
            snapshot.offsetBeats + (startBeat - snapshot.startBeat) * snapshot.playbackRate,
          )
        : snapshot.offsetBeats,
    ...(startBeat === snapped.beat && snapped.snapGuideBeat !== undefined
      ? { snapGuideBeat: snapped.snapGuideBeat }
      : {}),
  };
}

export function findClipsInMarquee(
  project: Project,
  startBeat: number,
  endBeat: number,
  startContentY: number,
  endContentY: number,
  expandedAutomationLaneIds: ReadonlySet<string> = new Set(),
): string[] {
  const beatMin = Math.min(startBeat, endBeat);
  const beatMax = Math.max(startBeat, endBeat);
  const yMin = Math.min(startContentY, endContentY);
  const yMax = Math.max(startContentY, endContentY);
  const layout = buildLayout(project, expandedAutomationLaneIds);
  const result: string[] = [];

  for (const track of project.tracks) {
    const top = layout.trackTops.get(track.id) ?? RULER_H;
    if (top + track.height < yMin || top > yMax) continue;
    for (const clipId of track.timelineClips) {
      const clip = project.clips[clipId];
      if (!clip) continue;
      if (clip.startBeat + clip.lengthBeats >= beatMin && clip.startBeat <= beatMax) {
        result.push(clipId);
      }
    }
  }
  return result;
}

export function attachClipDragHandler(
  canvas: HTMLCanvasElement,
  timeline: TimelineCanvas,
  opts: DragOpts,
): () => void {
  let drag: DragState = { kind: "idle" };
  let pinch: PinchGesture | null = null;
  const touchPoints = new Map<number, GesturePoint>();
  const suppressedTouchPointers = new Set<number>();

  const pointFromEvent = (event: PointerEvent | MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const capturePointer = (pointerId: number) => {
    try {
      canvas.setPointerCapture(pointerId);
    } catch {
      // Synthetic tests and older embedded browsers may not expose capture.
    }
  };

  const releasePointer = (pointerId: number) => {
    try {
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    } catch {
      // The pointer can already be released by the browser on cancellation.
    }
  };

  const clearLongPress = (state: DragState = drag): void => {
    if (state.kind !== "pressed" || state.longPressTimer === null) return;
    window.clearTimeout(state.longPressTimer);
    state.longPressTimer = null;
  };

  const armLongPress = (state: Extract<DragState, { kind: "pressed" }>): void => {
    if (state.pointerType !== "touch") return;
    state.longPressTimer = window.setTimeout(() => {
      if (drag.kind !== "pressed" || drag.pointerId !== state.pointerId) return;
      drag.longPressReady = true;
      drag.longPressTimer = null;
      canvas.style.cursor = drag.hit.kind === "clip" ? "grab" : "context-menu";
    }, TOUCH_LONG_PRESS_MS);
  };

  const endPinch = (endedPointerId: number): void => {
    const current = pinch;
    pinch = null;
    releasePointer(endedPointerId);
    if (!current) return;
    for (const pointerId of current.pointerIds) {
      if (pointerId === endedPointerId || !touchPoints.has(pointerId)) continue;
      suppressedTouchPointers.add(pointerId);
      releasePointer(pointerId);
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const { x, y } = pointFromEvent(event);
    if (event.pointerType === "touch") {
      touchPoints.set(event.pointerId, { x, y });
      if (touchPoints.size >= 2) {
        event.preventDefault();
        if (drag.kind !== "idle") finishInteraction(false);
        const entries = [...touchPoints.entries()].slice(0, 2);
        const first = entries[0];
        const second = entries[1];
        if (!first || !second) return;
        const ui = useUiStore.getState();
        pinch = {
          pointerIds: [first[0], second[0]],
          start: {
            first: first[1],
            second: second[1],
            zoomX: ui.zoomX,
            scrollX: ui.scrollX,
            contentInsetX: HEADER_W,
          },
        };
        capturePointer(first[0]);
        capturePointer(second[0]);
        opts.focusTarget?.focus({ preventScroll: true });
        return;
      }
    }
    if (drag.kind !== "idle") return;
    const handleRadius =
      event.pointerType === "touch" ? TOUCH_HANDLE_RADIUS_PX : MOUSE_HANDLE_RADIUS_PX;
    const hit = timeline.hitTest(x, y, handleRadius);
    capturePointer(event.pointerId);
    (opts.focusTarget ?? canvas).focus({ preventScroll: true });
    event.preventDefault();

    if (hit.kind === "ruler" && event.pointerType !== "touch") {
      drag = { kind: "scrubbing", pointerId: event.pointerId };
      seekTo(hit.beat);
      return;
    }
    if (hit.kind === "track-header" && event.pointerType !== "touch") {
      useUiStore.getState().selectTrack(hit.trackId);
      releasePointer(event.pointerId);
      return;
    }
    const ui = useUiStore.getState();
    const pressed: Extract<DragState, { kind: "pressed" }> = {
      kind: "pressed",
      pointerId: event.pointerId,
      startX: x,
      startY: y,
      hit,
      pointerType: event.pointerType,
      additive: event.shiftKey,
      toggle: event.ctrlKey || event.metaKey,
      duplicate: event.ctrlKey || event.metaKey,
      createRequested: event.altKey,
      startScrollX: ui.scrollX,
      startScrollY: ui.scrollY,
      longPressReady: false,
      longPressTimer: null,
    };
    drag = pressed;
    armLongPress(pressed);
  };

  const onPointerMove = (event: PointerEvent) => {
    const point = pointFromEvent(event);
    if (event.pointerType === "touch" && touchPoints.has(event.pointerId)) {
      touchPoints.set(event.pointerId, point);
    }
    if (pinch?.pointerIds.includes(event.pointerId)) {
      const first = touchPoints.get(pinch.pointerIds[0]);
      const second = touchPoints.get(pinch.pointerIds[1]);
      if (!first || !second) return;
      event.preventDefault();
      const next = resolveTimelinePinch(pinch.start, first, second);
      const ui = useUiStore.getState();
      ui.setZoom(next.zoomX, undefined);
      ui.setScroll(next.scrollX, undefined);
      return;
    }
    if (suppressedTouchPointers.has(event.pointerId)) return;
    if (drag.kind === "idle") {
      updateIdleCursor(point.x, point.y, event.pointerType);
      return;
    }
    if (event.pointerId !== drag.pointerId) return;
    event.preventDefault();

    if (drag.kind === "pressed") {
      const distance = Math.hypot(point.x - drag.startX, point.y - drag.startY);
      const threshold = drag.pointerType === "touch" ? TOUCH_PAN_THRESHOLD_PX : DRAG_THRESHOLD_PX;
      if (distance < threshold) return;
      if (drag.pointerType === "touch" && !(drag.hit.kind === "clip" && drag.longPressReady)) {
        clearLongPress(drag);
        drag = {
          kind: "panning",
          pointerId: drag.pointerId,
          startX: drag.startX,
          startY: drag.startY,
          startScrollX: drag.startScrollX,
          startScrollY: drag.startScrollY,
        };
        canvas.style.cursor = "grabbing";
      } else {
        clearLongPress(drag);
        drag = promotePressedState(drag);
      }
      if (drag.kind === "idle") return;
    }

    if (drag.kind === "scrubbing") {
      const ui = useUiStore.getState();
      seekTo(xToBeat(point.x, ui.zoomX, ui.scrollX));
      return;
    }
    if (drag.kind === "panning") {
      const next = draggedScroll(
        { x: drag.startScrollX, y: drag.startScrollY },
        { x: drag.startX, y: drag.startY },
        point,
      );
      useUiStore.getState().setScroll(next.x, next.y);
      return;
    }
    if (drag.kind === "moving") {
      updateMovePreview(drag, point.x, point.y, event.altKey);
      return;
    }
    if (drag.kind === "resizing") {
      updateResizePreview(drag, point.x, event.altKey);
      return;
    }
    if (drag.kind === "marquee") {
      drag.currentX = point.x;
      drag.currentY = point.y;
      timeline.setDragOverlay({
        marquee: {
          startX: drag.startX,
          startY: drag.startY,
          endX: point.x,
          endY: point.y,
        },
      });
      canvas.style.cursor = "crosshair";
      return;
    }
    if (drag.kind === "creating") {
      updateCreatePreview(drag, point.x, event.altKey);
    }
  };

  const promotePressedState = (pressed: Extract<DragState, { kind: "pressed" }>): DragState => {
    if (pressed.hit.kind === "clip") {
      const clip = useProjectStore.getState().project.clips[pressed.hit.clipId];
      if (!clip) return { kind: "idle" };
      const snapshot = snapshotClip(clip);
      if (pressed.hit.handle !== "body" && pressed.pointerType !== "touch") {
        ensureSelectedForDrag(clip);
        useHistoryStore.getState().beginGroup(t("history.clipResize"));
        canvas.style.cursor = "ew-resize";
        return {
          kind: "resizing",
          pointerId: pressed.pointerId,
          side: pressed.hit.handle,
          snapshot,
          preview: {
            startBeat: snapshot.startBeat,
            lengthBeats: snapshot.lengthBeats,
            offsetBeats: snapshot.offsetBeats,
          },
        };
      }

      ensureSelectedForDrag(clip);
      const selectedIds = useUiStore.getState().selectedClipIds;
      const project = useProjectStore.getState().project;
      const orderedIds = [clip.id, ...selectedIds].filter(
        (id, index, ids) => ids.indexOf(id) === index,
      );
      const snapshots = orderedIds.flatMap((id) => {
        const selected = project.clips[id];
        return selected ? [snapshotClip(selected)] : [];
      });
      useHistoryStore
        .getState()
        .beginGroup(pressed.duplicate ? t("history.clipDuplicateMove") : t("history.clipMove"));
      canvas.style.cursor = "grabbing";
      return {
        kind: "moving",
        pointerId: pressed.pointerId,
        startX: pressed.startX,
        startY: pressed.startY,
        anchorClipId: clip.id,
        snapshots,
        duplicate: pressed.duplicate,
        placements: snapshots,
        valid: true,
      };
    }

    if (pressed.hit.kind === "empty" && pressed.hit.trackId) {
      const trackId = pressed.hit.trackId;
      const project = useProjectStore.getState().project;
      const track = project.tracks.find((candidate) => candidate.id === trackId);
      const clipType = track ? clipTypeForTrack(track.type) : null;
      if (pressed.createRequested && clipType) {
        useHistoryStore.getState().beginGroup(t("history.clipCreate"));
        canvas.style.cursor = "crosshair";
        return {
          kind: "creating",
          pointerId: pressed.pointerId,
          trackId,
          clipType,
          startBeat: Math.max(0, pressed.hit.beat),
          previewStartBeat: Math.max(0, pressed.hit.beat),
          previewLengthBeats: MIN_CLIP_LENGTH_BEATS,
        };
      }
      canvas.style.cursor = "crosshair";
      return {
        kind: "marquee",
        pointerId: pressed.pointerId,
        startX: pressed.startX,
        startY: pressed.startY,
        currentX: pressed.startX,
        currentY: pressed.startY,
        additive: pressed.additive,
        startTrackId: pressed.hit.trackId,
      };
    }
    return { kind: "idle" };
  };

  const updateMovePreview = (
    state: Extract<DragState, { kind: "moving" }>,
    x: number,
    y: number,
    disableSnap: boolean,
  ) => {
    const project = useProjectStore.getState().project;
    const ui = useUiStore.getState();
    const rawDelta = (x - state.startX) / ui.zoomX;
    const snap = resolveMoveSnap(
      project,
      state.snapshots,
      rawDelta,
      ui.zoomX,
      ui.snap,
      disableSnap,
    );
    const targetTrack = timeline.getTrackAtViewportY(y);
    const mapped = mapClipPlacements(
      project,
      state.snapshots,
      state.anchorClipId,
      targetTrack?.id ?? null,
      snap.deltaBeats,
    );
    state.placements = mapped.placements;
    state.valid = mapped.valid;
    canvas.style.cursor = mapped.valid ? "grabbing" : "not-allowed";
    timeline.setDragOverlay({
      ghosts: toGhosts(project, mapped.placements, !mapped.valid),
      dimmedClipIds: state.snapshots.map((snapshot) => snapshot.clipId),
      ...(snap.snapGuideBeat !== undefined ? { snapBeat: snap.snapGuideBeat } : {}),
    });
  };

  const updateResizePreview = (
    state: Extract<DragState, { kind: "resizing" }>,
    x: number,
    disableSnap: boolean,
  ) => {
    const project = useProjectStore.getState().project;
    const ui = useUiStore.getState();
    state.preview = resolveResizePreview(
      project,
      state.snapshot,
      state.side,
      xToBeat(x, ui.zoomX, ui.scrollX),
      ui.zoomX,
      ui.snap,
      disableSnap,
    );
    timeline.setDragOverlay({
      ghosts: [
        {
          trackId: state.snapshot.trackId,
          startBeat: state.preview.startBeat,
          lengthBeats: state.preview.lengthBeats,
        },
      ],
      dimmedClipIds: [state.snapshot.clipId],
      ...(state.preview.snapGuideBeat !== undefined
        ? { snapBeat: state.preview.snapGuideBeat }
        : {}),
    });
  };

  const updateCreatePreview = (
    state: Extract<DragState, { kind: "creating" }>,
    x: number,
    disableSnap: boolean,
  ) => {
    const project = useProjectStore.getState().project;
    const ui = useUiStore.getState();
    const rawBeat = Math.max(0, xToBeat(x, ui.zoomX, ui.scrollX));
    const currentBeat = disableSnap ? rawBeat : snapBeat(rawBeat, ui.snap, project.meta.timeSig);
    state.previewStartBeat = Math.min(state.startBeat, currentBeat);
    state.previewLengthBeats = Math.max(
      MIN_CLIP_LENGTH_BEATS,
      Math.abs(currentBeat - state.startBeat),
    );
    timeline.setDragOverlay({
      ghosts: [
        {
          trackId: state.trackId,
          startBeat: state.previewStartBeat,
          lengthBeats: state.previewLengthBeats,
        },
      ],
      snapBeat: currentBeat,
    });
  };

  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === "touch") touchPoints.delete(event.pointerId);
    if (pinch?.pointerIds.includes(event.pointerId)) {
      event.preventDefault();
      endPinch(event.pointerId);
      return;
    }
    if (suppressedTouchPointers.delete(event.pointerId)) {
      releasePointer(event.pointerId);
      return;
    }
    if (drag.kind === "idle" || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    finishInteraction(true, event);
  };

  const onPointerCancel = (event: PointerEvent) => {
    if (event.pointerType === "touch") touchPoints.delete(event.pointerId);
    if (pinch?.pointerIds.includes(event.pointerId)) {
      endPinch(event.pointerId);
      return;
    }
    if (suppressedTouchPointers.delete(event.pointerId)) {
      releasePointer(event.pointerId);
      return;
    }
    if (drag.kind === "idle" || event.pointerId !== drag.pointerId) return;
    finishInteraction(false, event);
  };

  const onLostPointerCapture = (event: PointerEvent) => {
    if (pinch?.pointerIds.includes(event.pointerId)) {
      touchPoints.delete(event.pointerId);
      endPinch(event.pointerId);
      return;
    }
    if (suppressedTouchPointers.delete(event.pointerId)) return;
    if (drag.kind === "idle" || event.pointerId !== drag.pointerId) return;
    finishInteraction(false, event);
  };

  const finishInteraction = (commit: boolean, event?: PointerEvent) => {
    if (drag.kind === "idle") return;
    const finished = drag;
    const pointerId = finished.pointerId;
    clearLongPress(finished);

    if (commit && finished.kind === "pressed") {
      if (finished.pointerType === "touch" && finished.longPressReady && event) {
        opts.onContextMenu(event, finished.hit);
      } else {
        commitClick(finished);
      }
    } else if (commit && finished.kind === "moving") {
      commitMove(finished);
    } else if (commit && finished.kind === "resizing") {
      commitResize(finished);
    } else if (commit && finished.kind === "marquee") {
      commitMarquee(finished);
    } else if (commit && finished.kind === "creating") {
      commitCreate(finished);
    }

    if (
      finished.kind === "moving" ||
      finished.kind === "resizing" ||
      finished.kind === "creating"
    ) {
      useHistoryStore.getState().endGroup();
    }
    drag = { kind: "idle" };
    timeline.setDragOverlay(null);
    canvas.style.cursor = "default";
    releasePointer(pointerId);
    if (event) {
      const point = pointFromEvent(event);
      updateIdleCursor(point.x, point.y, event.pointerType);
    }
  };

  const commitClick = (state: Extract<DragState, { kind: "pressed" }>) => {
    const ui = useUiStore.getState();
    if (state.hit.kind === "ruler") {
      seekTo(state.hit.beat);
      return;
    }
    if (state.hit.kind === "track-header") {
      ui.selectTrack(state.hit.trackId);
      return;
    }
    if (state.hit.kind === "clip") {
      const clip = useProjectStore.getState().project.clips[state.hit.clipId];
      if (!clip) return;
      if (!state.additive && !state.toggle) ui.selectTrack(clip.trackId);
      ui.selectClips([clip.id], state.toggle ? "toggle" : state.additive ? "add" : "replace");
      return;
    }
    if (state.hit.kind === "empty") {
      if (state.hit.trackId) ui.selectTrack(state.hit.trackId);
      if (!state.additive) ui.selectClips([], "replace");
    }
  };

  const commitMove = (state: Extract<DragState, { kind: "moving" }>) => {
    if (!state.valid || state.placements.length === 0) return;
    const store = useProjectStore.getState();
    let targetIds = state.snapshots.map((snapshot) => snapshot.clipId);
    if (state.duplicate) {
      targetIds = store.duplicateClips(targetIds);
      if (targetIds.length !== state.placements.length) {
        if (targetIds.length > 0) store.deleteClips(targetIds);
        return;
      }
    }
    store.updateClips(
      state.placements.flatMap((placement, index) => {
        const clipId = targetIds[index];
        if (!clipId) return [];
        return [
          {
            clipId,
            patch: {
              trackId: placement.trackId,
              startBeat: placement.startBeat,
            } satisfies Partial<Clip>,
          },
        ];
      }),
    );
    if (state.duplicate) useUiStore.getState().selectClips(targetIds, "replace");
  };

  const commitResize = (state: Extract<DragState, { kind: "resizing" }>) => {
    const patch = (
      state.snapshot.type === "audio"
        ? {
            startBeat: state.preview.startBeat,
            lengthBeats: state.preview.lengthBeats,
            offsetBeats: state.preview.offsetBeats,
          }
        : {
            startBeat: state.preview.startBeat,
            lengthBeats: state.preview.lengthBeats,
          }
    ) as Partial<Clip>;
    useProjectStore.getState().updateClips([{ clipId: state.snapshot.clipId, patch }]);
  };

  const commitMarquee = (state: Extract<DragState, { kind: "marquee" }>) => {
    const project = useProjectStore.getState().project;
    const ui = useUiStore.getState();
    const ids = findClipsInMarquee(
      project,
      xToBeat(Math.max(HEADER_W, state.startX), ui.zoomX, ui.scrollX),
      xToBeat(Math.max(HEADER_W, state.currentX), ui.zoomX, ui.scrollX),
      state.startY + ui.scrollY,
      state.currentY + ui.scrollY,
      ui.expandedAutomationLaneIds,
    );
    if (!state.additive && state.startTrackId) ui.selectTrack(state.startTrackId);
    ui.selectClips(ids, state.additive ? "add" : "replace");
  };

  const commitCreate = (state: Extract<DragState, { kind: "creating" }>) => {
    const store = useProjectStore.getState();
    const clipId = store.addClip(
      state.trackId,
      state.clipType,
      state.previewStartBeat,
      state.previewLengthBeats,
    );
    const ui = useUiStore.getState();
    ui.selectTrack(state.trackId);
    ui.selectClips([clipId], "replace");
    ui.setBottomTab(
      state.clipType === "pattern" ? "pattern" : state.clipType === "midi" ? "piano" : "device",
    );
  };

  const onDoubleClick = (event: MouseEvent) => {
    const { x, y } = pointFromEvent(event);
    const hit = timeline.hitTest(x, y);
    if (hit.kind === "empty" && hit.trackId) {
      const project = useProjectStore.getState().project;
      const track = project.tracks.find((candidate) => candidate.id === hit.trackId);
      const type = track ? clipTypeForTrack(track.type) : null;
      if (!track || !type) return;
      const ui = useUiStore.getState();
      const startBeat = snapBeat(Math.max(0, hit.beat), ui.snap, project.meta.timeSig);
      useHistoryStore.getState().beginGroup(t("history.clipCreate"));
      const clipId = useProjectStore
        .getState()
        .addClip(track.id, type, startBeat, project.meta.timeSig[0]);
      useHistoryStore.getState().endGroup();
      ui.selectTrack(track.id);
      ui.selectClips([clipId], "replace");
      ui.setBottomTab(type === "pattern" ? "pattern" : type === "midi" ? "piano" : "device");
    } else if (hit.kind === "clip") {
      const clip = useProjectStore.getState().project.clips[hit.clipId];
      if (!clip) return;
      const ui = useUiStore.getState();
      ui.selectTrack(clip.trackId);
      ui.selectClips([clip.id], "replace");
      ui.setBottomTab(
        clip.type === "pattern" ? "pattern" : clip.type === "midi" ? "piano" : "device",
      );
    }
  };

  const onContextMenu = (event: MouseEvent) => {
    const { x, y } = pointFromEvent(event);
    opts.onContextMenu(event, timeline.hitTest(x, y));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || drag.kind === "idle") return;
    event.preventDefault();
    finishInteraction(false);
  };

  function ensureSelectedForDrag(clip: Clip): void {
    const ui = useUiStore.getState();
    if (ui.selectedClipIds.has(clip.id)) return;
    ui.selectTrack(clip.trackId);
    ui.selectClips([clip.id], "replace");
  }

  function updateIdleCursor(x: number, y: number, pointerType: string): void {
    const handleRadius = pointerType === "touch" ? TOUCH_HANDLE_RADIUS_PX : MOUSE_HANDLE_RADIUS_PX;
    const hit = timeline.hitTest(x, y, handleRadius);
    canvas.style.cursor =
      hit.kind === "clip"
        ? hit.handle === "body"
          ? "grab"
          : "ew-resize"
        : hit.kind === "ruler"
          ? "col-resize"
          : hit.kind === "empty" && hit.trackId
            ? "crosshair"
            : "default";
  }

  function seekTo(beat: number): void {
    seek(Math.max(0, beat));
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("lostpointercapture", onLostPointerCapture);
  canvas.addEventListener("dblclick", onDoubleClick);
  canvas.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("keydown", onKeyDown);

  return () => {
    const capturedPinchPointers = pinch?.pointerIds ?? [];
    pinch = null;
    for (const pointerId of capturedPinchPointers) releasePointer(pointerId);
    touchPoints.clear();
    suppressedTouchPointers.clear();
    finishInteraction(false);
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointercancel", onPointerCancel);
    canvas.removeEventListener("lostpointercapture", onLostPointerCapture);
    canvas.removeEventListener("dblclick", onDoubleClick);
    canvas.removeEventListener("contextmenu", onContextMenu);
    window.removeEventListener("keydown", onKeyDown);
  };
}

function snapshotClip(clip: Clip): DragClipSnapshot {
  return {
    clipId: clip.id,
    type: clip.type,
    trackId: clip.trackId,
    startBeat: clip.startBeat,
    lengthBeats: clip.lengthBeats,
    offsetBeats: clip.type === "audio" ? clip.offsetBeats : 0,
    playbackRate: clip.type === "audio" ? 2 ** (clip.pitchSemitones / 12) : 1,
  };
}

function toGhosts(
  project: Project,
  placements: readonly ClipPlacement[],
  invalid: boolean,
): TimelineGhostOverlay[] {
  return placements.map((placement) => {
    const trackColor = project.tracks.find((track) => track.id === placement.trackId)?.color;
    return {
      trackId: placement.trackId,
      startBeat: placement.startBeat,
      lengthBeats: placement.lengthBeats,
      ...(trackColor ? { color: `${trackColor}44` } : {}),
      invalid,
    };
  });
}

function resolveEdgeBeat(
  project: Project,
  ignoredClipId: string,
  rawBeat: number,
  zoomX: number,
  snap: SnapValue,
  disabled: boolean,
): { beat: number; snapGuideBeat?: number } {
  if (disabled) return { beat: rawBeat };
  const magnet = findClosestMagneticDelta(project, [rawBeat], new Set([ignoredClipId]), zoomX);
  if (magnet) {
    return { beat: rawBeat + magnet.adjustment, snapGuideBeat: magnet.guideBeat };
  }
  const beat = snapBeat(rawBeat, snap, project.meta.timeSig);
  return { beat, snapGuideBeat: beat };
}

function findClosestMagneticDelta(
  project: Project,
  movingEdges: readonly number[],
  ignoredClipIds: ReadonlySet<string>,
  zoomX: number,
): { adjustment: number; guideBeat: number } | null {
  const thresholdBeats = MAGNET_THRESHOLD_PX / Math.max(1, zoomX);
  let best: { adjustment: number; guideBeat: number } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const clip of Object.values(project.clips)) {
    if (ignoredClipIds.has(clip.id)) continue;
    const fixedEdges = [clip.startBeat, clip.startBeat + clip.lengthBeats];
    for (const movingEdge of movingEdges) {
      for (const fixedEdge of fixedEdges) {
        const adjustment = fixedEdge - movingEdge;
        const distance = Math.abs(adjustment);
        if (distance <= thresholdBeats && distance < bestDistance) {
          bestDistance = distance;
          best = { adjustment, guideBeat: fixedEdge };
        }
      }
    }
  }
  return best;
}

/** Retained for keyboard shortcut integrations that split at the playhead. */
export function splitSelectedClipAtPlayhead(clipId: string): void {
  useProjectStore.getState().splitClip(clipId, getPositionBeats());
}
