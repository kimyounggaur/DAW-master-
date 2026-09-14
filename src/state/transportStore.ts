import { create } from "zustand";

export interface LoopState {
  enabled: boolean;
  startBeat: number;
  endBeat: number;
}

export interface TransportState {
  isPlaying: boolean;
  isRecording: boolean;
  loop: LoopState;
  metronomeOn: boolean;
  play: () => void;
  stop: () => void;
  toggleRecord: () => void;
  setLoop: (loop: Partial<LoopState>) => void;
  toggleLoop: () => void;
  toggleMetronome: () => void;
}

export const useTransportStore = create<TransportState>()((set) => ({
  isPlaying: false,
  isRecording: false,
  loop: { enabled: false, startBeat: 0, endBeat: 16 },
  metronomeOn: true,

  play: () => set({ isPlaying: true }),
  stop: () => set({ isPlaying: false, isRecording: false }),
  toggleRecord: () => set((s) => ({ isRecording: !s.isRecording })),
  setLoop: (loop) =>
    set((s) => ({
      loop: {
        enabled: loop.enabled ?? s.loop.enabled,
        startBeat: loop.startBeat ?? s.loop.startBeat,
        endBeat: loop.endBeat ?? s.loop.endBeat,
      },
    })),
  toggleLoop: () =>
    set((s) => ({ loop: { ...s.loop, enabled: !s.loop.enabled } })),
  toggleMetronome: () => set((s) => ({ metronomeOn: !s.metronomeOn })),
}));
