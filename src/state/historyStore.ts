import { create } from "zustand";
import { useProjectStore } from "./projectStore";
import type { Project } from "@/model/project";

export const HISTORY_MEMORY_LIMIT_BYTES = 40 * 1024 * 1024;

export interface HistoryEntry {
  id: number;
  project: Project;
  label: string;
  ts: number;
}

export interface HistoryState {
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  memoryBytes: number;
  recording: boolean;
  groupActive: boolean;
  groupLabel: string;
  groupStartProject: Project | null;
  groupEntryId: number | null;
  /** Capture the immutable project reference immediately before a mutation. */
  pushBefore: (label: string) => void;
  beginGroup: (label: string) => void;
  endGroup: () => void;
  undo: () => boolean;
  redo: () => boolean;
  clear: () => void;
}

let entryCounter = 0;

function makeEntry(project: Project, label: string): HistoryEntry {
  return { id: ++entryCounter, project, label, ts: Date.now() };
}

/**
 * Estimate the retained object graph, counting immer-shared objects only once.
 * This is deliberately approximate: it is a budget, not a heap profiler.
 */
export function estimateHistoryBytes(entries: readonly HistoryEntry[]): number {
  const seen = new WeakSet<object>();

  const visit = (value: unknown): number => {
    if (value === null || value === undefined) return 0;
    if (typeof value === "string") return value.length * 2;
    if (typeof value === "number") return 8;
    if (typeof value === "boolean") return 4;
    if (typeof value !== "object") return 0;
    if (seen.has(value)) return 0;
    seen.add(value);

    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;

    let bytes = Array.isArray(value) ? 24 : 16;
    for (const [key, child] of Object.entries(value)) {
      bytes += key.length * 2 + 8;
      bytes += visit(child);
    }
    return bytes;
  };

  let bytes = 0;
  for (const entry of entries) {
    bytes += 48 + entry.label.length * 2;
    bytes += visit(entry.project);
  }
  return bytes;
}

function fitBudget(
  undoStack: HistoryEntry[],
  redoStack: HistoryEntry[],
): { undoStack: HistoryEntry[]; redoStack: HistoryEntry[]; memoryBytes: number } {
  let undo = undoStack;
  let redo = redoStack;
  let memoryBytes = estimateHistoryBytes([...undo, ...redo]);

  if (memoryBytes > HISTORY_MEMORY_LIMIT_BYTES) {
    const undoCount = undo.length;
    const totalCount = undoCount + redo.length;
    let low = 1;
    let high = totalCount;
    while (low < high) {
      const removed = Math.floor((low + high) / 2);
      const removedUndo = Math.min(removed, undoCount);
      const removedRedo = Math.max(0, removed - undoCount);
      const candidateBytes = estimateHistoryBytes([
        ...undo.slice(removedUndo),
        ...redo.slice(removedRedo),
      ]);
      if (candidateBytes <= HISTORY_MEMORY_LIMIT_BYTES) high = removed;
      else low = removed + 1;
    }
    const removedUndo = Math.min(low, undoCount);
    const removedRedo = Math.max(0, low - undoCount);
    undo = undo.slice(removedUndo);
    redo = redo.slice(removedRedo);
    memoryBytes = estimateHistoryBytes([...undo, ...redo]);
  }

  return { undoStack: undo, redoStack: redo, memoryBytes };
}

export const useHistoryStore = create<HistoryState>()((set, get) => ({
  undoStack: [],
  redoStack: [],
  memoryBytes: 0,
  recording: true,
  groupActive: false,
  groupLabel: "",
  groupStartProject: null,
  groupEntryId: null,

  pushBefore: (label) => {
    const state = get();
    if (!state.recording || state.groupActive) return;
    const project = useProjectStore.getState().project;
    const entry = makeEntry(project, label);
    set(fitBudget([...state.undoStack, entry], []));
  },

  beginGroup: (label) => {
    const state = get();
    if (!state.recording || state.groupActive) return;
    const project = useProjectStore.getState().project;
    const entry = makeEntry(project, label);
    const fitted = fitBudget([...state.undoStack, entry], []);
    set({
      ...fitted,
      groupActive: true,
      groupLabel: label,
      groupStartProject: project,
      groupEntryId: fitted.undoStack.some((candidate) => candidate.id === entry.id)
        ? entry.id
        : null,
    });
  },

  endGroup: () => {
    const state = get();
    if (!state.groupActive) return;
    let undoStack = state.undoStack;
    if (
      state.groupEntryId !== null &&
      useProjectStore.getState().project === state.groupStartProject
    ) {
      undoStack = undoStack.filter((entry) => entry.id !== state.groupEntryId);
    }
    const fitted = fitBudget(undoStack, state.redoStack);
    set({
      ...fitted,
      groupActive: false,
      groupLabel: "",
      groupStartProject: null,
      groupEntryId: null,
    });
  },

  undo: () => {
    const state = get();
    if (state.groupActive) state.endGroup();
    const currentState = get();
    const previous = currentState.undoStack.at(-1);
    if (!previous) return false;

    const current = useProjectStore.getState().project;
    const fitted = fitBudget(
      currentState.undoStack.slice(0, -1),
      [...currentState.redoStack, makeEntry(current, previous.label)],
    );
    set({ ...fitted, recording: false });
    try {
      useProjectStore.getState().loadProject(previous.project);
    } finally {
      set({ recording: true });
    }
    return true;
  },

  redo: () => {
    const state = get();
    if (state.groupActive) state.endGroup();
    const currentState = get();
    const next = currentState.redoStack.at(-1);
    if (!next) return false;

    const current = useProjectStore.getState().project;
    const fitted = fitBudget(
      [...currentState.undoStack, makeEntry(current, next.label)],
      currentState.redoStack.slice(0, -1),
    );
    set({ ...fitted, recording: false });
    try {
      useProjectStore.getState().loadProject(next.project);
    } finally {
      set({ recording: true });
    }
    return true;
  },

  clear: () =>
    set({
      undoStack: [],
      redoStack: [],
      memoryBytes: 0,
      recording: true,
      groupActive: false,
      groupLabel: "",
      groupStartProject: null,
      groupEntryId: null,
    }),
}));
