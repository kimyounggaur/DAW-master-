import { create } from "zustand";
import type { Clip } from "@/model/clip";
import { useProjectStore } from "./projectStore";

export interface ClipboardState {
  clips: readonly Clip[];
  copyClips: (ids: readonly string[]) => number;
  clear: () => void;
}

/**
 * The clipboard owns detached data. It deliberately does not retain project
 * object references so a later edit, cut, or project load cannot mutate what
 * will be pasted.
 */
export const useClipboardStore = create<ClipboardState>()((set) => ({
  clips: [],

  copyClips: (ids) => {
    const project = useProjectStore.getState().project;
    const clips = [...new Set(ids)]
      .map((id) => project.clips[id])
      .filter((clip): clip is Clip => clip !== undefined)
      .map((clip) => structuredClone(clip));
    set({ clips });
    return clips.length;
  },

  clear: () => set({ clips: [] }),
}));
