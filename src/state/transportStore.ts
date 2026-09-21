import { create } from "zustand";

export interface LoopState {
  enabled: boolean;
  startBeat: number;
  endBeat: number;
}

export interface TransportState {
  isPlaying: boolean;
  isRecording: boolean;
  lastCommand: "play" | "pause" | "stop";
  commandRevision: number;
  playAnchor: { ctxTime: number; beat: number } | null;
  loop: LoopState;
  metronomeOn: boolean;
  play: () => void;
  playAt: (ctxTime: number, beat: number) => void;
  pause: () => void;
  stop: () => void;
  setRecording: (recording: boolean) => void;
  setLoop: (loop: Partial<LoopState>) => void;
  toggleLoop: () => void;
  toggleMetronome: () => void;
  setMetronome: (enabled: boolean) => void;
}

export const useTransportStore = create<TransportState>()((set) => ({
  isPlaying: false,
  isRecording: false,
  lastCommand: "stop",
  commandRevision: 0,
  playAnchor: null,
  loop: { enabled: false, startBeat: 0, endBeat: 16 },
  metronomeOn: true,

  play: () =>
    set((state) => ({
      isPlaying: true,
      lastCommand: "play",
      playAnchor: null,
      commandRevision: state.commandRevision + 1,
    })),
  playAt: (ctxTime, beat) =>
    set((state) => ({
      isPlaying: true,
      lastCommand: "play",
      playAnchor: {
        ctxTime: Number.isFinite(ctxTime) ? Math.max(0, ctxTime) : 0,
        beat: Number.isFinite(beat) ? Math.max(0, beat) : 0,
      },
      commandRevision: state.commandRevision + 1,
    })),
  pause: () =>
    set((state) => ({
      isPlaying: false,
      isRecording: false,
      lastCommand: "pause",
      playAnchor: null,
      commandRevision: state.commandRevision + 1,
    })),
  stop: () =>
    set((state) => ({
      isPlaying: false,
      isRecording: false,
      lastCommand: "stop",
      playAnchor: null,
      commandRevision: state.commandRevision + 1,
    })),
  setRecording: (isRecording) => set({ isRecording }),
  setLoop: (loop) =>
    set((s) => ({
      loop: {
        enabled: loop.enabled ?? s.loop.enabled,
        startBeat: loop.startBeat ?? s.loop.startBeat,
        endBeat: loop.endBeat ?? s.loop.endBeat,
      },
    })),
  toggleLoop: () => set((s) => ({ loop: { ...s.loop, enabled: !s.loop.enabled } })),
  toggleMetronome: () => set((s) => ({ metronomeOn: !s.metronomeOn })),
  setMetronome: (metronomeOn) => set({ metronomeOn }),
}));
