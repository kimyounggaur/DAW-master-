import { useEffect, useRef, useState } from "react";
import type { Note } from "@/model/note";
import { getPositionBeats, subscribePosition } from "@/audio/positionBus";
import { newId } from "@/lib/id";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { t } from "@/i18n";
import { PianoRollCanvas, KEY_W, NOTE_H, type CanvasRect } from "./PianoRollCanvas";
import {
  isPitchInScale,
  midiNoteName,
  moveNoteByKeyboard,
  quantizeGridBeats,
  quantizeNotes,
  snapNoteBeat,
  type QuantizeGrid,
} from "./noteEditing";
import { MAX_PREVIEW_MS, startNotePreview, type NotePreviewHandle } from "./notePreview";
import s from "./PianoRoll.module.css";

type Tool = "select" | "draw" | "erase";

interface Props {
  clipId: string;
}

interface PointerBase {
  pointerId: number;
  startX: number;
  startY: number;
}

type EditPointer =
  | (PointerBase & {
      kind: "move" | "resize-left" | "resize-right" | "velocity";
      primaryNoteId: string;
      originals: ReadonlyMap<string, Note>;
    })
  | (PointerBase & {
      kind: "marquee";
      baseSelection: ReadonlySet<string>;
    })
  | (PointerBase & { kind: "preview"; pitch: number });

interface PreviewRequest {
  token: symbol;
  pointerId: number;
  handle: NotePreviewHandle | null;
  timeout: ReturnType<typeof setTimeout> | null;
}

const MIN_NOTE_BEATS = 1 / 64;
const COMPACT_PIANO_QUERY = "(max-width: 767px), (max-height: 520px)";

function isCompactPianoViewport(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(COMPACT_PIANO_QUERY).matches;
}

function canvasPoint(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

function rectFromPoints(startX: number, startY: number, x: number, y: number): CanvasRect {
  return {
    x: Math.min(startX, x),
    y: Math.min(startY, y),
    width: Math.abs(x - startX),
    height: Math.abs(y - startY),
  };
}

function noteSnapshots(
  notes: readonly Note[],
  ids: ReadonlySet<string>,
): ReadonlyMap<string, Note> {
  const result = new Map<string, Note>();
  for (const note of notes) {
    if (ids.has(note.id)) result.set(note.id, note);
  }
  return result;
}

function setPointerCaptureSafely(target: HTMLCanvasElement, pointerId: number): void {
  if (typeof target.setPointerCapture !== "function") return;
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // A browser can reject capture if the pointer already ended.
  }
}

function releasePointerCaptureSafely(target: HTMLCanvasElement, pointerId: number): void {
  if (typeof target.hasPointerCapture !== "function" || !target.hasPointerCapture(pointerId))
    return;
  target.releasePointerCapture(pointerId);
}

export function PianoRoll({ clipId }: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const pianoRollRef = useRef<PianoRollCanvas | null>(null);
  const editPointerRef = useRef<EditPointer | null>(null);
  const previewRef = useRef<PreviewRequest | null>(null);
  const [tool, setTool] = useState<Tool>("draw");
  const [zoomX, setZoomX] = useState(48);
  const zoomRef = useRef(zoomX);
  const [quantizeGrid, setQuantizeGrid] = useState<QuantizeGrid>("1/16");
  const [quantizeStrength, setQuantizeStrength] = useState(1);

  zoomRef.current = zoomX;
  const clip = useProjectStore((state) => state.project.clips[clipId]);
  const projectKey = useProjectStore((state) => state.project.meta.key);
  const setNotes = useProjectStore((state) => state.setClipNotes);
  const selectedNoteIds = useUiStore((state) => state.selectedNoteIds);
  const selectNotes = useUiStore((state) => state.selectNotes);

  useEffect(() => {
    const canvas = canvasRef.current;
    const overlay = overlayRef.current;
    if (!canvas || !overlay) return;
    const pianoRoll = new PianoRollCanvas(canvas, overlay, {
      getClip: () => {
        const current = useProjectStore.getState().project.clips[clipId];
        return current?.type === "midi" ? current : null;
      },
      getKey: () => useProjectStore.getState().project.meta.key,
      getZoomX: () => zoomRef.current,
      getPositionBeats,
      subscribePosition,
      getClipStartBeat: () => useProjectStore.getState().project.clips[clipId]?.startBeat ?? 0,
      getSelectedNoteIds: () => useUiStore.getState().selectedNoteIds,
    });
    pianoRollRef.current = pianoRoll;

    const unsubscribeProject = useProjectStore.subscribe(() => pianoRoll.invalidate());
    const resizeObserver = new ResizeObserver(() => pianoRoll.resize());
    if (wrapRef.current) resizeObserver.observe(wrapRef.current);
    pianoRoll.scrollToPitch(60);

    return () => {
      unsubscribeProject();
      resizeObserver.disconnect();
      pianoRoll.destroy();
      pianoRollRef.current = null;
    };
  }, [clipId]);

  useEffect(() => {
    pianoRollRef.current?.invalidate();
  }, [zoomX, selectedNoteIds, projectKey]);

  useEffect(
    () => () => {
      const preview = previewRef.current;
      if (preview?.timeout != null) clearTimeout(preview.timeout);
      preview?.handle?.stop();
      previewRef.current = null;
      const interaction = editPointerRef.current;
      if (
        interaction?.kind === "move" ||
        interaction?.kind === "resize-left" ||
        interaction?.kind === "resize-right" ||
        interaction?.kind === "velocity"
      ) {
        useHistoryStore.getState().endGroup();
      }
      editPointerRef.current = null;
    },
    [],
  );

  if (!clip || clip.type !== "midi") return null;

  const stopPreview = (pointerId?: number): void => {
    const preview = previewRef.current;
    if (!preview || (pointerId !== undefined && preview.pointerId !== pointerId)) return;
    previewRef.current = null;
    if (preview.timeout !== null) clearTimeout(preview.timeout);
    preview.handle?.stop();
    pianoRollRef.current?.setPreviewPitch(null);
  };

  const beginPreview = (pointerId: number, pitch: number): void => {
    stopPreview();
    const token = Symbol("piano-preview");
    const request: PreviewRequest = {
      token,
      pointerId,
      handle: null,
      timeout: setTimeout(() => stopPreview(pointerId), MAX_PREVIEW_MS),
    };
    previewRef.current = request;
    pianoRollRef.current?.setPreviewPitch(pitch);
    void startNotePreview(clip.trackId, pitch)
      .then((handle) => {
        if (previewRef.current?.token !== token) {
          handle?.stop();
          return;
        }
        request.handle = handle;
      })
      .catch(() => {
        if (previewRef.current?.token === token) stopPreview(pointerId);
      });
  };

  const finishPointer = (target: HTMLCanvasElement, pointerId: number): void => {
    const interaction = editPointerRef.current;
    if (!interaction || interaction.pointerId !== pointerId) return;
    editPointerRef.current = null;
    if (interaction.kind === "preview") stopPreview(pointerId);
    if (interaction.kind === "marquee") pianoRollRef.current?.setMarquee(null);
    if (
      interaction.kind === "move" ||
      interaction.kind === "resize-left" ||
      interaction.kind === "resize-right" ||
      interaction.kind === "velocity"
    ) {
      useHistoryStore.getState().endGroup();
    }
    releasePointerCaptureSafely(target, pointerId);
  };

  const beginNoteEdit = (
    event: React.PointerEvent<HTMLCanvasElement>,
    noteId: string,
    kind: "move" | "resize-left" | "resize-right" | "velocity",
  ): void => {
    const current = useProjectStore.getState().project.clips[clipId];
    if (!current || current.type !== "midi") return;
    const currentSelection = useUiStore.getState().selectedNoteIds;
    if (event.ctrlKey || event.metaKey) {
      selectNotes([noteId], "toggle");
    } else if (event.shiftKey) {
      selectNotes([noteId], "add");
    } else if (!currentSelection.has(noteId)) {
      selectNotes([noteId], "replace");
    }
    const nextSelection = useUiStore.getState().selectedNoteIds;
    if (!nextSelection.has(noteId)) return;
    const originals = noteSnapshots(current.notes, nextSelection);
    if (originals.size === 0) return;
    const point = canvasPoint(event.currentTarget, event.clientX, event.clientY);
    useHistoryStore
      .getState()
      .beginGroup(kind === "velocity" ? t("history.noteVelocity") : t("history.noteEdit"));
    editPointerRef.current = {
      kind,
      pointerId: event.pointerId,
      startX: point.x,
      startY: point.y,
      primaryNoteId: noteId,
      originals,
    };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    rootRef.current?.focus({ preventScroll: true });
    const pianoRoll = pianoRollRef.current;
    if (!pianoRoll) return;
    const point = canvasPoint(event.currentTarget, event.clientX, event.clientY);
    const hit = pianoRoll.hitTest(point.x, point.y);
    setPointerCaptureSafely(event.currentTarget, event.pointerId);

    if (hit.kind === "key") {
      beginPreview(event.pointerId, hit.pitch);
      editPointerRef.current = {
        kind: "preview",
        pointerId: event.pointerId,
        startX: point.x,
        startY: point.y,
        pitch: hit.pitch,
      };
      return;
    }

    if (isCompactPianoViewport()) {
      const current = useProjectStore.getState().project.clips[clipId];
      if (!current || current.type !== "midi") {
        releasePointerCaptureSafely(event.currentTarget, event.pointerId);
        return;
      }
      if (hit.kind === "note" || hit.kind === "velocity") {
        useHistoryStore.getState().pushBefore(t("history.touchDeleteNote"));
        setNotes(
          clipId,
          current.notes.filter((note) => note.id !== hit.noteId),
        );
        selectNotes([], "replace");
      } else if (hit.kind === "empty") {
        const gridBeats = quantizeGridBeats(quantizeGrid);
        const note: Note = {
          id: newId(),
          pitch: hit.pitch,
          startBeat: snapNoteBeat(Math.max(0, hit.beat), quantizeGrid),
          lengthBeats: gridBeats,
          velocity: 0.8,
        };
        useHistoryStore.getState().pushBefore(t("history.touchAddNote"));
        setNotes(clipId, [...current.notes, note]);
        selectNotes([note.id], "replace");
      }
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      return;
    }

    if (tool === "erase") {
      if (hit.kind === "note" || hit.kind === "velocity") {
        useHistoryStore.getState().pushBefore(t("history.noteDelete"));
        const current = useProjectStore.getState().project.clips[clipId];
        if (current?.type === "midi") {
          setNotes(
            clipId,
            current.notes.filter((note) => note.id !== hit.noteId),
          );
          selectNotes([hit.noteId], "toggle");
        }
      }
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      return;
    }

    if (hit.kind === "velocity") {
      beginNoteEdit(event, hit.noteId, "velocity");
      if (!editPointerRef.current)
        releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      return;
    }

    if (hit.kind === "note") {
      const kind =
        hit.handle === "left" ? "resize-left" : hit.handle === "right" ? "resize-right" : "move";
      beginNoteEdit(event, hit.noteId, kind);
      if (!editPointerRef.current)
        releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      return;
    }

    if (hit.kind === "empty" && tool === "draw") {
      const gridBeats = quantizeGridBeats(quantizeGrid);
      const note: Note = {
        id: newId(),
        pitch: hit.pitch,
        startBeat: snapNoteBeat(Math.max(0, hit.beat), quantizeGrid),
        lengthBeats: gridBeats,
        velocity: 0.8,
      };
      const current = useProjectStore.getState().project.clips[clipId];
      if (current?.type !== "midi") return;
      useHistoryStore.getState().beginGroup(t("history.noteDraw"));
      setNotes(clipId, [...current.notes, note]);
      selectNotes([note.id], "replace");
      editPointerRef.current = {
        kind: "resize-right",
        pointerId: event.pointerId,
        startX: point.x,
        startY: point.y,
        primaryNoteId: note.id,
        originals: new Map([[note.id, note]]),
      };
      return;
    }

    if (hit.kind === "empty" && tool === "select") {
      const baseSelection = event.shiftKey
        ? new Set(useUiStore.getState().selectedNoteIds)
        : new Set<string>();
      if (!event.shiftKey) selectNotes([], "replace");
      editPointerRef.current = {
        kind: "marquee",
        pointerId: event.pointerId,
        startX: point.x,
        startY: point.y,
        baseSelection,
      };
      pianoRoll.setMarquee({ x: point.x, y: point.y, width: 0, height: 0 });
      return;
    }

    releasePointerCaptureSafely(event.currentTarget, event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>): void => {
    const interaction = editPointerRef.current;
    const pianoRoll = pianoRollRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId || !pianoRoll) return;
    const point = canvasPoint(event.currentTarget, event.clientX, event.clientY);
    if (interaction.kind === "preview") return;

    if (interaction.kind === "marquee") {
      const rect = rectFromPoints(interaction.startX, interaction.startY, point.x, point.y);
      pianoRoll.setMarquee(rect);
      const ids = new Set(interaction.baseSelection);
      for (const id of pianoRoll.notesInRect(rect)) ids.add(id);
      selectNotes([...ids], "replace");
      return;
    }

    const current = useProjectStore.getState().project.clips[clipId];
    const primary = interaction.originals.get(interaction.primaryNoteId);
    if (!current || current.type !== "midi" || !primary) return;

    if (interaction.kind === "move") {
      const rawBeatDelta = (point.x - interaction.startX) / zoomRef.current;
      let beatDelta =
        snapNoteBeat(primary.startBeat + rawBeatDelta, quantizeGrid) - primary.startBeat;
      let pitchDelta = -Math.round((point.y - interaction.startY) / NOTE_H);
      for (const note of interaction.originals.values()) {
        beatDelta = Math.max(beatDelta, -note.startBeat);
        pitchDelta = Math.max(pitchDelta, -note.pitch);
        pitchDelta = Math.min(pitchDelta, 95 - note.pitch);
      }
      setNotes(
        clipId,
        current.notes.map((note) => {
          const original = interaction.originals.get(note.id);
          return original
            ? {
                ...note,
                startBeat: original.startBeat + beatDelta,
                pitch: original.pitch + pitchDelta,
              }
            : note;
        }),
      );
      return;
    }

    if (interaction.kind === "velocity") {
      const velocityDelta = (interaction.startY - point.y) / 100;
      setNotes(
        clipId,
        current.notes.map((note) => {
          const original = interaction.originals.get(note.id);
          return original
            ? { ...note, velocity: Math.max(0.05, Math.min(1, original.velocity + velocityDelta)) }
            : note;
        }),
      );
      return;
    }

    const rawBeatDelta = (point.x - interaction.startX) / zoomRef.current;
    if (interaction.kind === "resize-right") {
      let beatDelta = Math.max(
        MIN_NOTE_BEATS - primary.lengthBeats,
        snapNoteBeat(primary.lengthBeats + rawBeatDelta, quantizeGrid) - primary.lengthBeats,
      );
      for (const note of interaction.originals.values()) {
        beatDelta = Math.max(beatDelta, MIN_NOTE_BEATS - note.lengthBeats);
      }
      setNotes(
        clipId,
        current.notes.map((note) => {
          const original = interaction.originals.get(note.id);
          return original ? { ...note, lengthBeats: original.lengthBeats + beatDelta } : note;
        }),
      );
      return;
    }

    let beatDelta =
      snapNoteBeat(primary.startBeat + rawBeatDelta, quantizeGrid) - primary.startBeat;
    for (const note of interaction.originals.values()) {
      beatDelta = Math.max(beatDelta, -note.startBeat);
      beatDelta = Math.min(beatDelta, note.lengthBeats - MIN_NOTE_BEATS);
    }
    setNotes(
      clipId,
      current.notes.map((note) => {
        const original = interaction.originals.get(note.id);
        return original
          ? {
              ...note,
              startBeat: original.startBeat + beatDelta,
              lengthBeats: original.lengthBeats - beatDelta,
            }
          : note;
      }),
    );
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    const pianoRoll = pianoRollRef.current;
    if (!pianoRoll) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      setZoomX((current) => Math.max(8, Math.min(256, current * (event.deltaY > 0 ? 0.9 : 1.1))));
      return;
    }
    const horizontal = event.shiftKey ? event.deltaY + event.deltaX : event.deltaX;
    const vertical = event.shiftKey ? 0 : event.deltaY;
    pianoRoll.scrollBy(horizontal, vertical);
  };

  const onQuantize = (): void => {
    const current = useProjectStore.getState().project.clips[clipId];
    if (!current || current.type !== "midi") return;
    useHistoryStore.getState().pushBefore(t("history.noteQuantize"));
    setNotes(
      clipId,
      quantizeNotes(
        current.notes,
        useUiStore.getState().selectedNoteIds,
        quantizeGrid,
        quantizeStrength,
      ),
    );
  };

  const onEditorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    const key = event.key.toLowerCase();
    if (key === "v" || key === "b" || key === "e") {
      event.preventDefault();
      event.stopPropagation();
      setTool(key === "v" ? "select" : key === "b" ? "draw" : "erase");
      return;
    }
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    const selected = useUiStore.getState().selectedNoteIds;
    if (selected.size === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const current = useProjectStore.getState().project.clips[clipId];
    if (current?.type !== "midi") return;
    useHistoryStore.getState().pushBefore(t("history.noteDelete"));
    setNotes(
      clipId,
      current.notes.filter((note) => !selected.has(note.id)),
    );
    selectNotes([], "replace");
  };

  const onAccessibleNoteKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    noteId: string,
  ): void => {
    const direction =
      event.key === "ArrowLeft"
        ? "left"
        : event.key === "ArrowRight"
          ? "right"
          : event.key === "ArrowUp"
            ? "up"
            : event.key === "ArrowDown"
              ? "down"
              : null;
    const current = useProjectStore.getState().project.clips[clipId];
    if (!current || current.type !== "midi") return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      selectNotes([noteId], "replace");
      setTool("select");
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      event.stopPropagation();
      useHistoryStore.getState().pushBefore(t("history.keyboardDeleteNote"));
      setNotes(
        clipId,
        current.notes.filter((note) => note.id !== noteId),
      );
      selectNotes([], "replace");
      return;
    }
    if (!direction) return;
    const source = current.notes.find((note) => note.id === noteId);
    if (!source) return;
    const moved = moveNoteByKeyboard(source, direction, quantizeGrid);
    if (moved.startBeat === source.startBeat && moved.pitch === source.pitch) return;
    event.preventDefault();
    event.stopPropagation();
    useHistoryStore.getState().pushBefore(t("history.keyboardMoveNote"));
    setNotes(
      clipId,
      current.notes.map((note) => (note.id === noteId ? moved : note)),
    );
    selectNotes([noteId], "replace");
    pianoRollRef.current?.setAccessibilityFocus(noteId);
  };

  const outOfScaleCount = clip.notes.reduce(
    (count, note) => count + (isPitchInScale(note.pitch, projectKey) ? 0 : 1),
    0,
  );

  return (
    <div
      ref={rootRef}
      className={s.root}
      role="application"
      aria-label={t("piano.editorLabel", { name: clip.name })}
      aria-describedby={`piano-roll-help-${clip.id}`}
      tabIndex={0}
      onKeyDown={onEditorKeyDown}
    >
      <div className={s.toolbar}>
        <div className={s.precisionControls}>
          <button
            type="button"
            className={`${s.tool} ${tool === "select" ? s.active : ""}`}
            aria-label={t("piano.selectToolLabel")}
            aria-pressed={tool === "select"}
            onClick={() => setTool("select")}
          >
            {t("piano.selectTool")}
          </button>
          <button
            type="button"
            className={`${s.tool} ${tool === "draw" ? s.active : ""}`}
            aria-label={t("piano.drawToolLabel")}
            aria-pressed={tool === "draw"}
            onClick={() => setTool("draw")}
          >
            {t("piano.drawTool")}
          </button>
          <button
            type="button"
            className={`${s.tool} ${tool === "erase" ? s.active : ""}`}
            aria-label={t("piano.eraseToolLabel")}
            aria-pressed={tool === "erase"}
            onClick={() => setTool("erase")}
          >
            {t("piano.eraseTool")}
          </button>
          <label className={s.field}>
            <span>{t("piano.grid")}</span>
            <select
              aria-label={t("piano.noteGrid")}
              value={quantizeGrid}
              onChange={(event) => setQuantizeGrid(event.target.value as QuantizeGrid)}
            >
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
              <option value="1/32">1/32</option>
              <option value="1/8T">{t("piano.tripletEight")}</option>
              <option value="1/16T">{t("piano.tripletSixteen")}</option>
            </select>
          </label>
          <label className={s.field}>
            <span>{t("piano.strength", { value: Math.round(quantizeStrength * 100) })}</span>
            <input
              aria-label={t("piano.quantizeStrength")}
              aria-valuetext={t("common.percent", {
                value: Math.round(quantizeStrength * 100),
              })}
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={quantizeStrength}
              onChange={(event) => setQuantizeStrength(Number(event.target.value))}
            />
          </label>
          <button type="button" className={s.tool} onClick={onQuantize}>
            {t("piano.quantize")}
          </button>
        </div>
        <span className={s.compactHint}>{t("piano.compactHint")}</span>
        <div className={s.spacer} />
        {outOfScaleCount > 0 ? (
          <span className={s.scaleWarning}>
            {t("piano.outOfScaleCount", { count: outOfScaleCount })}
          </span>
        ) : null}
        <span className={s.meta}>
          {t("piano.projectKey", { tonic: projectKey.tonic, scale: projectKey.scale })}
        </span>
        <span className={s.meta}>{t("piano.zoom", { value: Math.round(zoomX) })}</span>
        <span className={s.meta}>{t("piano.keyPadding", { value: KEY_W })}</span>
      </div>
      <div ref={wrapRef} className={s.canvasWrap} onWheel={onWheel}>
        <canvas
          ref={canvasRef}
          className={s.canvas}
          tabIndex={-1}
          aria-hidden="true"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(event) => finishPointer(event.currentTarget, event.pointerId)}
          onPointerCancel={(event) => finishPointer(event.currentTarget, event.pointerId)}
          onLostPointerCapture={(event) => finishPointer(event.currentTarget, event.pointerId)}
        />
        <canvas ref={overlayRef} className={s.overlayCanvas} aria-hidden="true" />
        <span className={s.hint}>{t("piano.interactionHint")}</span>
      </div>
      <div className={s.srOnly} role="group" aria-label={t("piano.noteNavigation")}>
        <p id={`piano-roll-help-${clip.id}`}>
          {t("piano.noteNavigationHelp")}
        </p>
        <ul>
          {clip.notes.map((note) => {
            const outOfScale = !isPitchInScale(note.pitch, projectKey);
            const label = t("piano.noteLabel", {
              note: midiNoteName(note.pitch),
              start: note.startBeat.toFixed(2),
              length: note.lengthBeats.toFixed(2),
              velocity: Math.round(note.velocity * 100),
              outOfScale: outOfScale ? t("piano.outOfScaleSuffix") : "",
            });
            return (
              <li key={note.id}>
                <button
                  type="button"
                  data-a11y-note={note.id}
                  aria-label={label}
                  aria-pressed={selectedNoteIds.has(note.id)}
                  onFocus={() => {
                    pianoRollRef.current?.scrollToPitch(note.pitch);
                    pianoRollRef.current?.setAccessibilityFocus(note.id);
                  }}
                  onBlur={() => pianoRollRef.current?.setAccessibilityFocus(null)}
                  onClick={() => selectNotes([note.id], "replace")}
                  onKeyDown={(event) => onAccessibleNoteKeyDown(event, note.id)}
                >
                  {label}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
