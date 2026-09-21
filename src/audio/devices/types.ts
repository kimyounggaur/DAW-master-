export type ParamScale = "linear" | "log" | "db";

export interface Param {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
  scale: ParamScale;
  unit?: string;
  step?: number;
}

export interface AudioDevice {
  kind: string;
  input: GainNode;
  output: GainNode;
  params: Param[];
  /** Native AudioParams that are safe to schedule without coupled side effects. */
  automationParams: Readonly<Record<string, AudioParam>>;
  set: (id: string, value: number) => void;
  get: (id: string) => number;
  setBypass: (bypass: boolean) => void;
  dispose: () => void;
}

export interface AudioDeviceFactoryOptions {
  /** Project tempo used by tempo-synchronised parameters during offline render. */
  bpm?: number;
  /** Defaults to true when bpm is omitted and false for an injected bpm. */
  followProjectTempo?: boolean;
}
