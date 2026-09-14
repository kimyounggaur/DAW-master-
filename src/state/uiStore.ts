import { create } from "zustand";

export type SnapValue = "bar" | "beat" | "1/16";
export type MainView = "timeline" | "launcher" | "mixer";
export type BottomTab = "device" | "pattern" | "piano" | "automation";
export type LeftTab = "samples" | "instruments" | "effects" | "templates";
export type SaveState = "idle" | "saving" | "saved" | "error";
export type SelectionMode = "replace" | "add" | "toggle";

export interface UiState {
  selectedTrackId: string | null;
  selectedClipIds: Set<string>;
  selectedNoteIds: Set<string>;
  zoomX: number;
  zoomY: number;
  scrollX: number;
  scrollY: number;
  snap: SnapValue;
  mainView: MainView;
  bottomTab: BottomTab;
  leftTab: LeftTab;
  bottomVisible: boolean;
  saveState: SaveState;
  toast: { id: number; message: string; kind: "info" | "error" | "success" } | null;
  selectTrack: (id: string | null) => void;
  selectClip: (id: string | null, mode?: SelectionMode) => void;
  selectClips: (ids: readonly string[], mode: SelectionMode) => void;
  selectNotes: (ids: readonly string[], mode: SelectionMode) => void;
  setZoom: (x?: number, y?: number) => void;
  setScroll: (x?: number, y?: number) => void;
  setSnap: (snap: SnapValue) => void;
  setMainView: (v: MainView) => void;
  setBottomTab: (t: BottomTab) => void;
  setLeftTab: (t: LeftTab) => void;
  setBottomVisible: (v: boolean) => void;
  setSaveState: (state: SaveState) => void;
  showToast: (message: string, kind?: "info" | "error" | "success") => void;
  clearToast: () => void;
}

let toastCounter = 0;

function updateSelection(
  current: ReadonlySet<string>,
  ids: readonly string[],
  mode: SelectionMode,
): Set<string> {
  const next = mode === "replace" ? new Set<string>() : new Set(current);
  for (const id of ids) {
    if (!id) continue;
    if (mode === "toggle" && next.has(id)) next.delete(id);
    else next.add(id);
  }
  return next;
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

/** The last selected clip is the one shown in single-item editors. */
export function primarySelectedClipId(
  state: Pick<UiState, "selectedClipIds">,
): string | null {
  let primary: string | null = null;
  for (const id of state.selectedClipIds) primary = id;
  return primary;
}

export const useUiStore = create<UiState>()((set) => ({
  selectedTrackId: null,
  selectedClipIds: new Set(),
  selectedNoteIds: new Set(),
  zoomX: 32,
  zoomY: 64,
  scrollX: 0,
  scrollY: 0,
  snap: "1/16",
  mainView: "timeline",
  bottomTab: "device",
  leftTab: "samples",
  bottomVisible: true,
  saveState: "idle",
  toast: null,

  selectTrack: (id) =>
    set({
      selectedTrackId: id,
      selectedClipIds: new Set(),
      selectedNoteIds: new Set(),
    }),
  selectClip: (id, mode = "replace") =>
    set((state) => {
      const selectedClipIds = updateSelection(
        state.selectedClipIds,
        id === null ? [] : [id],
        mode,
      );
      return setsEqual(selectedClipIds, state.selectedClipIds)
        ? state
        : { selectedClipIds, selectedNoteIds: new Set<string>() };
    }),
  selectClips: (ids, mode) =>
    set((state) => {
      const selectedClipIds = updateSelection(state.selectedClipIds, ids, mode);
      return setsEqual(selectedClipIds, state.selectedClipIds)
        ? state
        : { selectedClipIds, selectedNoteIds: new Set<string>() };
    }),
  selectNotes: (ids, mode) =>
    set((state) => {
      const selectedNoteIds = updateSelection(state.selectedNoteIds, ids, mode);
      return setsEqual(selectedNoteIds, state.selectedNoteIds)
        ? state
        : { selectedNoteIds };
    }),
  setZoom: (x, y) =>
    set((s) => ({
      zoomX: x !== undefined ? Math.max(4, Math.min(256, x)) : s.zoomX,
      zoomY: y !== undefined ? Math.max(28, Math.min(200, y)) : s.zoomY,
    })),
  setScroll: (x, y) =>
    set((s) => ({
      scrollX: x !== undefined ? Math.max(0, x) : s.scrollX,
      scrollY: y !== undefined ? Math.max(0, y) : s.scrollY,
    })),
  setSnap: (snap) => set({ snap }),
  setMainView: (v) => set({ mainView: v }),
  setBottomTab: (t) => set({ bottomTab: t, bottomVisible: true }),
  setLeftTab: (t) => set({ leftTab: t }),
  setBottomVisible: (v) => set({ bottomVisible: v }),
  setSaveState: (saveState) => set({ saveState }),
  showToast: (message, kind = "info") => {
    const id = ++toastCounter;
    set({ toast: { id, message, kind } });
    setTimeout(() => {
      const cur = (useUiStore.getState().toast);
      if (cur && cur.id === id) set({ toast: null });
    }, 4000);
  },
  clearToast: () => set({ toast: null }),
}));
