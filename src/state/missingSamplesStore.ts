import { create } from "zustand";
import { t } from "@/i18n";
import type { Project } from "@/model/project";
import { useHistoryStore } from "./historyStore";
import { useProjectStore, type ClipUpdate } from "./projectStore";
import {
  buildSampleReferenceUpdates,
  defaultMissingSampleDependencies,
  findMissingSampleIds,
  inspectRelinkFiles,
  persistRelinkCandidate,
  type MissingSampleDependencies,
  type RelinkCandidate,
} from "@/storage/missingSamples";

export interface MissingSamplesState {
  missingSampleIds: Set<string>;
  checking: boolean;
  linking: boolean;
  pendingMismatch: RelinkCandidate | null;
  error: string | null;
  scanProject: (
    project: Readonly<Project>,
    dependencies?: MissingSampleDependencies,
  ) => Promise<void>;
  relinkFiles: (
    files: readonly File[],
    dependencies?: MissingSampleDependencies,
  ) => Promise<void>;
  setMismatchTarget: (sampleId: string) => void;
  confirmManualRelink: (
    dependencies?: MissingSampleDependencies,
  ) => Promise<void>;
  dismissMismatch: () => void;
  setMissingSampleIds: (ids: Iterable<string>) => void;
  clear: () => void;
}

let operationRevision = 0;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : t("samples.processingFailed");
}

export const useMissingSamplesStore = create<MissingSamplesState>()((set, get) => ({
  missingSampleIds: new Set(),
  checking: false,
  linking: false,
  pendingMismatch: null,
  error: null,

  scanProject: async (project, dependencies = defaultMissingSampleDependencies) => {
    const revision = ++operationRevision;
    set({ checking: true, error: null });
    try {
      const missingSampleIds = await findMissingSampleIds(project, dependencies);
      if (revision !== operationRevision) return;
      const pending = get().pendingMismatch;
      set({
        missingSampleIds,
        checking: false,
        pendingMismatch:
          pending && missingSampleIds.has(pending.expectedSampleId) ? pending : null,
      });
    } catch (error) {
      if (revision !== operationRevision) return;
      set({ checking: false, error: errorMessage(error) });
    }
  },

  relinkFiles: async (files, dependencies = defaultMissingSampleDependencies) => {
    if (files.length === 0 || get().missingSampleIds.size === 0) return;
    const revision = ++operationRevision;
    const expectedIds = new Set(get().missingSampleIds);
    set({ linking: true, pendingMismatch: null, error: null });
    try {
      const candidates = await inspectRelinkFiles(expectedIds, files, dependencies);
      const remaining = new Set(expectedIds);
      const linked = new Set<string>();
      for (const candidate of candidates) {
        if (!candidate.matches || linked.has(candidate.actualSampleId)) continue;
        const result = await persistRelinkCandidate(candidate, false, dependencies);
        if (result.status !== "linked") continue;
        linked.add(result.storedSampleId);
        remaining.delete(result.expectedSampleId);
      }
      if (revision !== operationRevision) return;

      const unmatched = candidates.find((candidate) => !candidate.matches);
      const target = remaining.values().next().value;
      set({
        missingSampleIds: remaining,
        linking: false,
        pendingMismatch:
          unmatched && typeof target === "string"
            ? { ...unmatched, expectedSampleId: target }
            : null,
      });
    } catch (error) {
      if (revision !== operationRevision) return;
      set({ linking: false, error: errorMessage(error) });
    }
  },

  setMismatchTarget: (sampleId) =>
    set((state) => {
      if (!state.pendingMismatch || !state.missingSampleIds.has(sampleId)) return state;
      return {
        pendingMismatch: { ...state.pendingMismatch, expectedSampleId: sampleId },
      };
    }),

  confirmManualRelink: async (dependencies = defaultMissingSampleDependencies) => {
    const candidate = get().pendingMismatch;
    if (!candidate || get().linking) return;
    const revision = ++operationRevision;
    set({ linking: true, error: null });
    try {
      const result = await persistRelinkCandidate(candidate, true, dependencies);
      if (result.status !== "linked") {
        if (revision === operationRevision) set({ linking: false });
        return;
      }
      if (revision !== operationRevision) return;
      const project = useProjectStore.getState().project;
      const referenceUpdates = buildSampleReferenceUpdates(
        project,
        result.expectedSampleId,
        result.storedSampleId,
      );
      const updates: ClipUpdate[] = referenceUpdates.map((update) => ({
        clipId: update.clipId,
        patch: { sampleId: update.replacementSampleId },
      }));
      if (updates.length > 0) {
        useHistoryStore.getState().beginGroup(t("history.missingSampleManualLink"));
        try {
          useProjectStore.getState().updateClips(updates);
        } finally {
          useHistoryStore.getState().endGroup();
        }
      }
      const remaining = new Set(get().missingSampleIds);
      remaining.delete(result.expectedSampleId);
      remaining.delete(result.storedSampleId);
      set({
        missingSampleIds: remaining,
        linking: false,
        pendingMismatch: null,
      });
    } catch (error) {
      if (revision !== operationRevision) return;
      set({ linking: false, error: errorMessage(error) });
    }
  },

  dismissMismatch: () => set({ pendingMismatch: null }),
  setMissingSampleIds: (ids) => {
    operationRevision += 1;
    set({
      missingSampleIds: new Set([...ids].filter(Boolean)),
      checking: false,
      linking: false,
      pendingMismatch: null,
      error: null,
    });
  },
  clear: () => {
    operationRevision += 1;
    set({
      missingSampleIds: new Set(),
      checking: false,
      linking: false,
      pendingMismatch: null,
      error: null,
    });
  },
}));
