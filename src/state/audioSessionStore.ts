import { create } from "zustand";

export type BackgroundPlaybackPolicy = "pause" | "continue";
export type AudioGestureReason = "initial" | "context" | "session" | null;

export interface AudioSessionState {
  needsGesture: boolean;
  interrupted: boolean;
  gestureReason: AudioGestureReason;
  availabilityRevision: number;
  backgroundPolicy: BackgroundPlaybackPolicy;
  setGestureReason: (reason: AudioGestureReason) => void;
  setBackgroundPolicy: (value: BackgroundPlaybackPolicy) => void;
}

export const useAudioSessionStore = create<AudioSessionState>()((set) => ({
  needsGesture: false,
  interrupted: false,
  gestureReason: null,
  availabilityRevision: 0,
  backgroundPolicy: "pause",
  setGestureReason: (gestureReason) =>
    set((state) =>
      state.gestureReason === gestureReason
        ? state
        : {
            gestureReason,
            needsGesture: gestureReason !== null,
            interrupted: gestureReason === "context" || gestureReason === "session",
            availabilityRevision: state.availabilityRevision + 1,
          },
    ),
  setBackgroundPolicy: (backgroundPolicy) => set({ backgroundPolicy }),
}));
