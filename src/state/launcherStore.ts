import { create } from "zustand";

export interface ActiveLaunch {
  clipId: string;
  launchedAtBeat: number;
  launchId: string;
}

export interface PendingLaunch {
  trackId: string;
  clipId: string | null; // null = stop
  launchAtBeat: number;
  launchId: string;
}

export interface LauncherTarget {
  trackId: string;
  clipId: string | null;
}

export type LauncherCommand =
  | {
      readonly id: number;
      readonly type: "launch";
      readonly targets: readonly LauncherTarget[];
      readonly immediate: boolean;
      readonly beatsPerBar: number;
    }
  | {
      readonly id: number;
      readonly type: "stop-all";
      readonly trackIds: readonly string[];
    };

export interface LauncherState {
  /** trackId → current launch, including its phase origin. */
  active: Record<string, ActiveLaunch | null>;
  /** trackId → pending launch info */
  pending: Record<string, PendingLaunch | null>;
  /** Last UI command; the audio launcher controller is its sole consumer. */
  command: LauncherCommand | null;
  commandSequence: number;
  setActive: (trackId: string, launch: ActiveLaunch | null) => void;
  setPending: (trackId: string, p: PendingLaunch | null) => void;
  queueLaunch: (
    targets: readonly LauncherTarget[],
    options: { immediate: boolean; beatsPerBar: number },
  ) => void;
  queueStopAll: (trackIds: readonly string[]) => void;
  /** Rebase audible launches after the scheduler starts a new raw-beat epoch. */
  rebaseActive: (launchedAtBeat: number) => void;
  clearTrack: (trackId: string) => void;
  clear: () => void;
}

export const useLauncherStore = create<LauncherState>()((set) => ({
  active: {},
  pending: {},
  command: null,
  commandSequence: 0,
  setActive: (trackId, launch) =>
    set((s) => ({ active: { ...s.active, [trackId]: launch } })),
  setPending: (trackId, p) =>
    set((s) => ({ pending: { ...s.pending, [trackId]: p } })),
  queueLaunch: (targets, options) =>
    set((state) => {
      const id = state.commandSequence + 1;
      return {
        commandSequence: id,
        command: Object.freeze({
          id,
          type: "launch" as const,
          targets: Object.freeze(
            targets.map((target) => Object.freeze({ ...target })),
          ),
          immediate: options.immediate,
          beatsPerBar: options.beatsPerBar,
        }),
      };
    }),
  queueStopAll: (trackIds) =>
    set((state) => {
      const id = state.commandSequence + 1;
      return {
        commandSequence: id,
        command: Object.freeze({
          id,
          type: "stop-all" as const,
          trackIds: Object.freeze([...new Set(trackIds)]),
        }),
      };
    }),
  rebaseActive: (launchedAtBeat) =>
    set((state) => {
      const active: Record<string, ActiveLaunch | null> = {};
      for (const [trackId, launch] of Object.entries(state.active)) {
        if (!launch) continue;
        active[trackId] = { ...launch, launchedAtBeat };
      }
      return { active, pending: {} };
    }),
  clearTrack: (trackId) =>
    set((state) => {
      const active = { ...state.active };
      const pending = { ...state.pending };
      delete active[trackId];
      delete pending[trackId];
      return { active, pending };
    }),
  clear: () => set({ active: {}, pending: {}, command: null }),
}));
