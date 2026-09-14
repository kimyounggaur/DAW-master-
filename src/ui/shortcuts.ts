import { engine } from "@/audio/engine";
import { getPositionBeats, seek } from "@/audio/positionBus";
import type { Clip } from "@/model/clip";
import type { Track } from "@/model/track";
import { newId } from "@/lib/id";
import { useClipboardStore } from "@/state/clipboardStore";
import { useHistoryStore } from "@/state/historyStore";
import {
  trackAcceptsClip,
  useProjectStore,
} from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore, type SnapValue } from "@/state/uiStore";

export interface ShortcutDefinition {
  keys: string;
  label: string;
  group: "편집" | "이동" | "트랜스포트" | "보기";
}

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  { keys: "Ctrl/Cmd + Z", label: "실행 취소", group: "편집" },
  { keys: "Ctrl/Cmd + Shift + Z", label: "다시 실행", group: "편집" },
  { keys: "Ctrl/Cmd + C", label: "클립 복사", group: "편집" },
  { keys: "Ctrl/Cmd + X", label: "클립 잘라내기", group: "편집" },
  { keys: "Ctrl/Cmd + V", label: "재생헤드에 붙여넣기", group: "편집" },
  { keys: "Ctrl/Cmd + D", label: "선택 클립 복제", group: "편집" },
  { keys: "Ctrl/Cmd + A", label: "현재 트랙 전체 선택", group: "편집" },
  { keys: "Delete / Backspace", label: "선택 클립 삭제", group: "편집" },
  { keys: "E", label: "재생헤드에서 분할", group: "편집" },
  { keys: "L", label: "선택 구간을 루프로", group: "편집" },
  { keys: "← / →", label: "스냅 단위 이동", group: "이동" },
  { keys: "Shift + ← / →", label: "스냅 10칸 이동", group: "이동" },
  { keys: "↑ / ↓", label: "위·아래 트랙으로 이동", group: "이동" },
  { keys: "1 / 2 / 3", label: "스냅: 마디 / 박 / 1/16", group: "이동" },
  { keys: "Space", label: "재생 / 일시정지", group: "트랜스포트" },
  { keys: "Shift + Space", label: "처음부터 재생", group: "트랜스포트" },
  { keys: "Enter", label: "재생헤드를 처음으로", group: "트랜스포트" },
  { keys: "?", label: "단축키 도움말", group: "보기" },
];

export interface ShortcutControllerOptions {
  toggleHelp: () => void;
  closeHelp: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(
    "input, textarea, select, button, a[href], [contenteditable=''], [contenteditable='true'], [role='textbox'], [role='button'], [role='slider'], [role='spinbutton']",
  ) !== null;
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
  withHistoryGroup("클립 잘라내기", () => {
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
    return [{
      source,
      track,
      startBeat: Math.max(0, position + source.startBeat - earliest),
    }];
  });
  if (pending.length === 0) {
    useUiStore.getState().showToast("붙여넣을 수 있는 호환 트랙이 없습니다.", "error");
    return;
  }

  const pastedIds: string[] = [];
  withHistoryGroup("클립 붙여넣기", () => {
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
  withHistoryGroup("클립 복제", () => {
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
  withHistoryGroup("클립 삭제", () => useProjectStore.getState().deleteClips(ids));
  useUiStore.getState().selectClips([], "replace");
}

function splitSelection(): void {
  const position = getPositionBeats();
  const clips = selectedClips().filter(
    (clip) => position > clip.startBeat && position < clip.startBeat + clip.lengthBeats,
  );
  if (clips.length === 0) return;
  withHistoryGroup("클립 분할", () => {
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
  withHistoryGroup("클립 이동", () => {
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
    useUiStore.getState().showToast("선택 클립을 해당 트랙으로 이동할 수 없습니다.", "error");
    return;
  }
  withHistoryGroup("클립 트랙 이동", () => useProjectStore.getState().updateClips(updates));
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
  const track = useProjectStore.getState().project.tracks.find(
    (candidate) => candidate.id === ui.selectedTrackId,
  );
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
