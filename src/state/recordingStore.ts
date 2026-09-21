import { create } from "zustand";
import { getAudioRecordingCapability } from "@/audio/recording/capability";
import type {
  AudioRecordingCapability,
  AudioRecordingPhase,
  AudioRecordingPreferences,
} from "@/audio/recording/types";

export const RECORDING_PREFERENCES_KEY = "flowdaw.audio-recording-preferences";

const DEFAULT_PREFERENCES: AudioRecordingPreferences = Object.freeze({
  monitoring: false,
  manualLatencyMs: 0,
  countInBars: 1,
  forceMetronome: true,
});

type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): PreferenceStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function safeManualLatency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(-1_000, Math.min(1_000, value)));
}

export function readRecordingPreferences(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): AudioRecordingPreferences {
  try {
    const raw = storage?.getItem(RECORDING_PREFERENCES_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const value = JSON.parse(raw) as Partial<AudioRecordingPreferences>;
    return {
      monitoring: value.monitoring === true,
      manualLatencyMs: safeManualLatency(value.manualLatencyMs ?? 0),
      countInBars: value.countInBars === 2 ? 2 : 1,
      forceMetronome: value.forceMetronome !== false,
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

function persistPreferences(
  preferences: AudioRecordingPreferences,
  storage: Pick<Storage, "setItem"> | null = browserStorage(),
): void {
  try {
    storage?.setItem(RECORDING_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Preferences still apply for the current session when storage is unavailable.
  }
}

export interface RecordingRuntimePatch {
  readonly phase?: AudioRecordingPhase;
  readonly sessionId?: string | null;
  readonly trackId?: string | null;
  readonly error?: string | null;
  readonly discardedReason?: string | null;
  readonly capturedFrames?: number;
}

export interface RecordingState {
  phase: AudioRecordingPhase;
  sessionId: string | null;
  trackId: string | null;
  error: string | null;
  discardedReason: string | null;
  capturedFrames: number;
  capability: AudioRecordingCapability;
  preferences: AudioRecordingPreferences;
  refreshCapability: () => AudioRecordingCapability;
  setMonitoring: (enabled: boolean) => void;
  setManualLatencyMs: (milliseconds: number) => void;
  setCountInBars: (bars: 1 | 2) => void;
  setForceMetronome: (enabled: boolean) => void;
}

function updatePreferences(
  set: (next: Partial<RecordingState>) => void,
  get: () => RecordingState,
  patch: Partial<AudioRecordingPreferences>,
): void {
  const preferences: AudioRecordingPreferences = {
    ...get().preferences,
    ...patch,
  };
  persistPreferences(preferences);
  set({ preferences });
}

export const useRecordingStore = create<RecordingState>()((set, get) => ({
  phase: "idle",
  sessionId: null,
  trackId: null,
  error: null,
  discardedReason: null,
  capturedFrames: 0,
  capability: getAudioRecordingCapability(),
  preferences: readRecordingPreferences(),
  refreshCapability: () => {
    const capability = getAudioRecordingCapability();
    set({ capability });
    return capability;
  },
  setMonitoring: (monitoring) => updatePreferences(set, get, { monitoring }),
  setManualLatencyMs: (manualLatencyMs) =>
    updatePreferences(set, get, { manualLatencyMs: safeManualLatency(manualLatencyMs) }),
  setCountInBars: (countInBars) => updatePreferences(set, get, { countInBars }),
  setForceMetronome: (forceMetronome) => updatePreferences(set, get, { forceMetronome }),
}));

/** @internal Recording controller state bridge; UI code should use the public actions above. */
export function publishRecordingRuntime(patch: RecordingRuntimePatch): void {
  useRecordingStore.setState(patch);
}

export function resetRecordingRuntime(discardedReason: string | null = null): void {
  useRecordingStore.setState({
    phase: "idle",
    sessionId: null,
    trackId: null,
    error: null,
    discardedReason,
    capturedFrames: 0,
  });
}
