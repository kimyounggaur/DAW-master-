import { create } from "zustand";

export type MidiChannelFilter = "all" | number;
export type MidiVelocityCurve = "soft" | "linear" | "hard";
export type MidiCapability = "unknown" | "supported" | "unsupported";
export type MidiAccessStatus = "idle" | "requesting" | "ready" | "denied" | "error" | "unsupported";

export interface MidiInputDevice {
  id: string;
  name: string;
  manufacturer: string;
  state: "connected" | "disconnected";
}

export interface MidiPreferences {
  selectedInputId: string | null;
  channelFilter: MidiChannelFilter;
  velocityCurve: MidiVelocityCurve;
  computerKeyboardEnabled: boolean;
}

interface MidiState extends MidiPreferences {
  capability: MidiCapability;
  accessStatus: MidiAccessStatus;
  inputs: MidiInputDevice[];
  errorMessage: string | null;
  setSelectedInputId: (id: string | null) => void;
  setChannelFilter: (channel: MidiChannelFilter) => void;
  setVelocityCurve: (curve: MidiVelocityCurve) => void;
  setComputerKeyboardEnabled: (enabled: boolean) => void;
  setCapability: (capability: MidiCapability) => void;
  setAccessStatus: (status: MidiAccessStatus, errorMessage?: string | null) => void;
  setInputs: (inputs: readonly MidiInputDevice[]) => void;
}

export const MIDI_PREFERENCES_STORAGE_KEY = "flowdaw:midi-preferences:v1";

export const DEFAULT_MIDI_PREFERENCES: Readonly<MidiPreferences> = Object.freeze({
  selectedInputId: null,
  channelFilter: "all",
  velocityCurve: "linear",
  computerKeyboardEnabled: false,
});

function browserStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isChannelFilter(value: unknown): value is MidiChannelFilter {
  return (
    value === "all" ||
    (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 16)
  );
}

function isVelocityCurve(value: unknown): value is MidiVelocityCurve {
  return value === "soft" || value === "linear" || value === "hard";
}

export function readMidiPreferences(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): MidiPreferences {
  if (!storage) return { ...DEFAULT_MIDI_PREFERENCES };
  try {
    const raw = storage.getItem(MIDI_PREFERENCES_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MIDI_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<MidiPreferences>;
    return {
      selectedInputId:
        typeof parsed.selectedInputId === "string" && parsed.selectedInputId.length > 0
          ? parsed.selectedInputId
          : null,
      channelFilter: isChannelFilter(parsed.channelFilter)
        ? parsed.channelFilter
        : DEFAULT_MIDI_PREFERENCES.channelFilter,
      velocityCurve: isVelocityCurve(parsed.velocityCurve)
        ? parsed.velocityCurve
        : DEFAULT_MIDI_PREFERENCES.velocityCurve,
      computerKeyboardEnabled:
        typeof parsed.computerKeyboardEnabled === "boolean"
          ? parsed.computerKeyboardEnabled
          : DEFAULT_MIDI_PREFERENCES.computerKeyboardEnabled,
    };
  } catch {
    return { ...DEFAULT_MIDI_PREFERENCES };
  }
}

export function persistMidiPreferences(
  preferences: Readonly<MidiPreferences>,
  storage: Pick<Storage, "setItem"> | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(MIDI_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Preference persistence is best effort; MIDI input remains usable.
  }
}

function persistState(state: MidiPreferences): void {
  persistMidiPreferences({
    selectedInputId: state.selectedInputId,
    channelFilter: state.channelFilter,
    velocityCurve: state.velocityCurve,
    computerKeyboardEnabled: state.computerKeyboardEnabled,
  });
}

const storedPreferences = readMidiPreferences();

export const useMidiStore = create<MidiState>()((set, get) => ({
  ...storedPreferences,
  capability: "unknown",
  accessStatus: "idle",
  inputs: [],
  errorMessage: null,

  setSelectedInputId: (selectedInputId) => {
    set({ selectedInputId });
    persistState(get());
  },
  setChannelFilter: (channelFilter) => {
    if (!isChannelFilter(channelFilter)) return;
    set({ channelFilter });
    persistState(get());
  },
  setVelocityCurve: (velocityCurve) => {
    set({ velocityCurve });
    persistState(get());
  },
  setComputerKeyboardEnabled: (computerKeyboardEnabled) => {
    set({ computerKeyboardEnabled });
    persistState(get());
  },
  setCapability: (capability) => set({ capability }),
  setAccessStatus: (accessStatus, errorMessage = null) => set({ accessStatus, errorMessage }),
  setInputs: (inputs) => set({ inputs: [...inputs] }),
}));
