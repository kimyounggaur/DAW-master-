import { engine } from "@/audio/engine";
import { getPositionBeats, seek } from "@/audio/positionBus";
import type { Clip } from "@/model/clip";
import type { Track } from "@/model/track";
import { newId } from "@/lib/id";
import { useClipboardStore } from "@/state/clipboardStore";
import { useHistoryStore } from "@/state/historyStore";
import { trackAcceptsClip, useProjectStore } from "@/state/projectStore";
import { useRecordingStore } from "@/state/recordingStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore, type SnapValue } from "@/state/uiStore";
import { t } from "@/i18n";

export type ShortcutGroup = "editing" | "navigation" | "transport" | "view";

export interface ShortcutDefinition {
  keys: string;
  label: string;
  group: ShortcutGroup;
}

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  { keys: "Ctrl/Cmd + Z", label: t("shortcuts.undo"), group: "editing" },
  { keys: "Ctrl/Cmd + Shift + Z", label: t("shortcuts.redo"), group: "editing" },
  { keys: "Ctrl/Cmd + C", label: t("shortcuts.copyClip"), group: "editing" },
  { keys: "Ctrl/Cmd + X", label: t("shortcuts.cutClip"), group: "editing" },
  { keys: "Ctrl/Cmd + V", label: t("shortcuts.pasteAtPlayhead"), group: "editing" },
  { keys: "Ctrl/Cmd + D", label: t("shortcuts.duplicateSelected"), group: "editing" },
  { keys: "Ctrl/Cmd + A", label: t("shortcuts.selectTrackClips"), group: "editing" },
  { keys: "Delete / Backspace", label: t("shortcuts.deleteSelected"), group: "editing" },
  { keys: "E", label: t("shortcuts.splitAtPlayhead"), group: "editing" },
  { keys: "L", label: t("shortcuts.loopSelection"), group: "editing" },
  { keys: "← / →", label: t("shortcuts.moveBySnap"), group: "navigation" },
  { keys: "Shift + ← / →", label: t("shortcuts.moveByTenSnaps"), group: "navigation" },
  { keys: "↑ / ↓", label: t("shortcuts.moveAcrossTracks"), group: "navigation" },
  { keys: "1 / 2 / 3", label: t("shortcuts.chooseSnap"), group: "navigation" },
  { keys: "Space", label: t("shortcuts.playPause"), group: "transport" },
  { keys: "Shift + Space", label: t("shortcuts.playFromStart"), group: "transport" },
  { keys: "Enter", label: t("shortcuts.rewind"), group: "transport" },
  { keys: "?", label: t("shortcuts.help"), group: "view" },
];

export interface ShortcutControllerOptions {
  toggleHelp: () => void;
  closeHelp: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest(
      "input, textarea, select, button, a[href], [contenteditable=''], [contenteditable='true'], [role='textbox'], [role='button'], [role='slider'], [role='spinbutton']",
    ) !== null
  );
}

function selectedClipIds(): string[] {
  return [...useUiStore.getState().selectedClipIds];
}

function selectedClips(): Clip[] {
  const project = useProjectStore.getState().project;
  return selectedClipIds()
    .map((id) => project.clips[id])
    .filter((clip): clip is Clip => clip !== undefined);
}

function withHistoryGroup(label: string, mutation: () => void): void {
  const history = useHistoryStore.getState();
  const ownsGroup = !history.groupActive;
  if (ownsGroup) history.beginGroup(label);
  try {
    mutation();
  } finally {
    if (ownsGroup) useHistoryStore.getState().endGroup();
  }
}

function copySelection(): number {
  return useClipboardStore.getState().copyClips(selectedClipIds());
}

function cutSelection(): void {
  const ids = selectedClipIds();
  if (ids.length === 0 || useClipboardStore.getState().copyClips(ids) === 0) return;
  withHistoryGroup(t("shortcuts.cutClip"), () => {
    useProjectStore.getState().deleteClips(ids);
  });
  useUiStore.getState().selectClips([], "replace");
}

interface PendingPaste {
  source: Clip;
  track: Track;
  startBeat: number;
}

function resolvePasteTrack(clip: Clip, tracks: readonly Track[]): Track | null {
  const original = tracks.find((track) => track.id === clip.trackId);
  if (original && trackAcceptsClip(original, clip)) return original;
  const selectedTrackId = useUiStore.getState().selectedTrackId;
  const selected = tracks.find((track) => track.id === selectedTrackId);
  if (selected && trackAcceptsClip(selected, clip)) return selected;
  return tracks.find((track) => trackAcceptsClip(track, clip)) ?? null;
}

function addClipboardClip(item: PendingPaste): string {
  const { source, track, startBeat } = item;
  const project = useProjectStore.getState();
  if (source.type === "audio") {
    return project.addClip(track.id, "audio", startBeat, source.lengthBeats, {
      name: source.name,
      loop: source.loop,
      sampleId: source.sampleId,
      offsetBeats: source.offsetBeats,
      gainDb: source.gainDb,
      fadeInBeats: source.fadeInBeats,
      fadeOutBeats: source.fadeOutBeats,
      pitchSemitones: source.pitchSemitones,
    });
  }
  if (source.type === "midi") {
    return project.addClip(track.id, "midi", startBeat, source.lengthBeats, {
      name: source.name,
      loop: source.loop,
      notes: source.notes.map((note) => ({ ...structuredClone(note), id: newId() })),
    });
  }
  return project.addClip(track.id, "pattern", startBeat, source.lengthBeats, {
    name: source.name,
    loop: source.loop,
    steps: structuredClone(source.steps),
    stepCount: source.stepCount,
    swing: source.swing,
  });
}

function pasteAtPlayhead(): void {
  const clipboard = useClipboardStore.getState().clips;
  if (clipboard.length === 0) return;
  const project = useProjectStore.getState().project;
  const earliest = Math.min(...clipboard.map((clip) => clip.startBeat));
  const position = getPositionBeats();
  const pending = clipboard.flatMap((source): PendingPaste[] => {
    const track = resolvePasteTrack(source, project.tracks);
    if (!track) return [];
    return [
      {
        source,
        track,
        startBeat: Math.max(0, position + source.startBeat - earliest),
      },
    ];
  });
  if (pending.length === 0) {
    useUiStore.getState().showToast(t("shortcuts.noCompatiblePasteTrack"), "error");
    return;
  }

  const pastedIds: string[] = [];
  withHistoryGroup(t("history.clipPaste"), () => {
    for (const item of pending) pastedIds.push(addClipboardClip(item));
  });
  useUiStore.getState().selectClips(pastedIds, "replace");
}

function duplicateSelection(): void {
  const clips = selectedClips();
  if (clips.length === 0) return;
  const earliest = Math.min(...clips.map((clip) => clip.startBeat));
  const latest = Math.max(...clips.map((clip) => clip.startBeat + clip.lengthBeats));
  let duplicatedIds: string[] = [];
  withHistoryGroup(t("history.clipDuplicate"), () => {
    duplicatedIds = useProjectStore.getState().duplicateClips(
      clips.map((clip) => clip.id),
      { beatOffset: Math.max(0.25, latest - earliest) },
    );
  });
  useUiStore.getState().selectClips(duplicatedIds, "replace");
}

function deleteSelection(): void {
  const ids = selectedClipIds();
  if (ids.length === 0) return;
  withHistoryGroup(t("history.clipDelete"), () => useProjectStore.getState().deleteClips(ids));
  useUiStore.getState().selectClips([], "replace");
}

function splitSelection(): void {
  const position = getPositionBeats();
  const clips = selectedClips().filter(
    (clip) => position > clip.startBeat && position < clip.startBeat + clip.lengthBeats,
  );
  if (clips.length === 0) return;
  withHistoryGroup(t("history.clipSplit"), () => {
    const state = useProjectStore.getState();
    for (const clip of clips) state.splitClip(clip.id, position);
  });
}

function loopSelection(): void {
  const clips = selectedClips();
  if (clips.length === 0) return;
  const startBeat = Math.min(...clips.map((clip) => clip.startBeat));
  const endBeat = Math.max(...clips.map((clip) => clip.startBeat + clip.lengthBeats));
  useTransportStore.getState().setLoop({ enabled: true, startBeat, endBeat });
}

function snapSize(snap: SnapValue, timeSig: readonly [number, number]): number {
  if (snap === "bar") return timeSig[0];
  if (snap === "beat") return 1;
  return 0.25;
}

function moveSelectionByGrid(direction: -1 | 1, multiplier: number): void {
  const clips = selectedClips();
  if (clips.length === 0) return;
  const ui = useUiStore.getState();
  const project = useProjectStore.getState().project;
  const desiredDelta = direction * multiplier * snapSize(ui.snap, project.meta.timeSig);
  const earliest = Math.min(...clips.map((clip) => clip.startBeat));
  const delta = Math.max(desiredDelta, -earliest);
  if (delta === 0) return;
  withHistoryGroup(t("history.clipMove"), () => {
    useProjectStore.getState().updateClips(
      clips.map((clip) => ({
        clipId: clip.id,
        patch: { startBeat: clip.startBeat + delta },
      })),
    );
  });
}

function moveSelectionAcrossTracks(direction: -1 | 1): void {
  const clips = selectedClips();
  if (clips.length === 0) return;
  const project = useProjectStore.getState().project;
  const updates = clips.flatMap((clip) => {
    const sourceIndex = project.tracks.findIndex((track) => track.id === clip.trackId);
    const target = project.tracks[sourceIndex + direction];
    return target && trackAcceptsClip(target, clip)
      ? [{ clipId: clip.id, patch: { trackId: target.id } }]
      : [];
  });
  if (updates.length !== clips.length) {
    useUiStore.getState().showToast(t("shortcuts.cannotMoveAcrossTracks"), "error");
    return;
  }
  withHistoryGroup(t("history.clipTrackMove"), () =>
    useProjectStore.getState().updateClips(updates),
  );
  const primary = clips.at(-1);
  if (primary) {
    const primaryUpdate = updates.find((update) => update.clipId === primary.id);
    if (primaryUpdate?.patch.trackId) {
      useUiStore.setState({ selectedTrackId: primaryUpdate.patch.trackId });
    }
  }
}

function selectCurrentTrackClips(): void {
  const ui = useUiStore.getState();
  if (!ui.selectedTrackId) return;
  const track = useProjectStore
    .getState()
    .project.tracks.find((candidate) => candidate.id === ui.selectedTrackId);
  if (track) ui.selectClips(track.timelineClips, "replace");
}

function setSnapFromKey(key: string): void {
  const snaps: Record<string, SnapValue> = { "1": "bar", "2": "beat", "3": "1/16" };
  const snap = snaps[key];
  if (snap) useUiStore.getState().setSnap(snap);
}

/** Returns true when the event belongs to a FlowDAW shortcut. */
export async function handleGlobalShortcut(
  event: KeyboardEvent,
  options: ShortcutControllerOptions,
): Promise<boolean> {
  if (event.defaultPrevented) return false;
  if (event.key === "Escape") {
    options.closeHelp();
    return false;
  }
  if (isEditableTarget(event.target)) return false;
  const command = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();

  if (command && key === "z") {
    event.preventDefault();
    if (event.shiftKey) useHistoryStore.getState().redo();
    else useHistoryStore.getState().undo();
    return true;
  }
  if (command && key === "y") {
    event.preventDefault();
    useHistoryStore.getState().redo();
    return true;
  }
  if (command && key === "c") {
    event.preventDefault();
    copySelection();
    return true;
  }
  if (command && key === "x") {
    event.preventDefault();
    cutSelection();
    return true;
  }
  if (command && key === "v") {
    event.preventDefault();
    pasteAtPlayhead();
    return true;
  }
  if (command && key === "d") {
    event.preventDefault();
    duplicateSelection();
    return true;
  }
  if (command && key === "a") {
    event.preventDefault();
    selectCurrentTrackClips();
    return true;
  }
  if (!command && !event.altKey && event.key === "?") {
    event.preventDefault();
    options.toggleHelp();
    return true;
  }
  if (!command && !event.altKey && event.code === "Space") {
    event.preventDefault();
    if (event.repeat) return true;
    const recordingPhase = useRecordingStore.getState().phase;
    if (recordingPhase === "requesting" || recordingPhase === "countIn") return true;
    const transport = useTransportStore.getState();
    if (event.shiftKey) {
      transport.stop();
      if (getPositionBeats() !== 0) seek(0);
      await engine.init();
      useTransportStore.getState().play();
    } else if (transport.isPlaying) {
      transport.pause();
    } else {
      await engine.init();
      useTransportStore.getState().play();
    }
    return true;
  }
  if (!command && !event.altKey && event.key === "Enter") {
    event.preventDefault();
    if (!event.repeat) seek(0);
    return true;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    deleteSelection();
    return true;
  }
  if (!command && !event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    event.preventDefault();
    moveSelectionByGrid(event.key === "ArrowLeft" ? -1 : 1, event.shiftKey ? 10 : 1);
    return true;
  }
  if (!command && !event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    event.preventDefault();
    moveSelectionAcrossTracks(event.key === "ArrowUp" ? -1 : 1);
    return true;
  }
  if (!command && !event.altKey && !event.shiftKey && key === "e") {
    event.preventDefault();
    splitSelection();
    return true;
  }
  if (!command && !event.altKey && !event.shiftKey && key === "l") {
    event.preventDefault();
    loopSelection();
    return true;
  }
  if (!command && !event.altKey && !event.shiftKey && /^[123]$/.test(event.key)) {
    event.preventDefault();
    setSnapFromKey(event.key);
    return true;
  }
  return false;
}

export function installGlobalShortcuts(options: ShortcutControllerOptions): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    void handleGlobalShortcut(event, options);
  };
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}
