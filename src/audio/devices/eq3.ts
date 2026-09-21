import type { AudioDevice, Param } from "./types";
import { t } from "@/i18n";

export const EQ3_PARAMS: readonly Param[] = [
  { id: "lowFreq", label: t("device.param.lowFrequency"), min: 40, max: 250, default: 80, scale: "log", unit: "Hz" },
  { id: "lowGain", label: t("device.param.lowGain"), min: -18, max: 18, default: 0, scale: "linear", unit: "dB" },
  {
    id: "midFreq",
    label: t("device.param.midFrequency"),
    min: 250,
    max: 5000,
    default: 1000,
    scale: "log",
    unit: "Hz",
  },
  { id: "midGain", label: t("device.param.midGain"), min: -18, max: 18, default: 0, scale: "linear", unit: "dB" },
  { id: "midQ", label: t("device.param.midQ"), min: 0.1, max: 5, default: 1, scale: "linear" },
  {
    id: "highFreq",
    label: t("device.param.highFrequency"),
    min: 4000,
    max: 16000,
    default: 8000,
    scale: "log",
    unit: "Hz",
  },
  { id: "highGain", label: t("device.param.highGain"), min: -18, max: 18, default: 0, scale: "linear", unit: "dB" },
];

export function createEq3(ctx: BaseAudioContext): AudioDevice {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  dry.gain.value = 0;
  const wet = ctx.createGain();
  wet.gain.value = 1;
  const low = ctx.createBiquadFilter();
  low.type = "lowshelf";
  const mid = ctx.createBiquadFilter();
  mid.type = "peaking";
  const high = ctx.createBiquadFilter();
  high.type = "highshelf";

  input.connect(low);
  low.connect(mid);
  mid.connect(high);
  high.connect(wet);
  wet.connect(output);
  input.connect(dry);
  dry.connect(output);

  const values: Record<string, number> = {};
  for (const p of EQ3_PARAMS) values[p.id] = p.default;

  const write = (param: AudioParam, value: number, immediate: boolean) => {
    if (immediate) param.value = value;
    else param.setTargetAtTime(value, ctx.currentTime, 0.008);
  };
  const apply = (immediate: boolean) => {
    write(low.frequency, values.lowFreq ?? 80, immediate);
    write(low.gain, values.lowGain ?? 0, immediate);
    write(mid.frequency, values.midFreq ?? 1000, immediate);
    write(mid.Q, values.midQ ?? 1, immediate);
    write(mid.gain, values.midGain ?? 0, immediate);
    write(high.frequency, values.highFreq ?? 8000, immediate);
    write(high.gain, values.highGain ?? 0, immediate);
  };
  const applyOne = (id: string, immediate: boolean) => {
    if (id === "lowFreq") write(low.frequency, values.lowFreq ?? 80, immediate);
    else if (id === "lowGain") write(low.gain, values.lowGain ?? 0, immediate);
    else if (id === "midFreq") write(mid.frequency, values.midFreq ?? 1000, immediate);
    else if (id === "midQ") write(mid.Q, values.midQ ?? 1, immediate);
    else if (id === "midGain") write(mid.gain, values.midGain ?? 0, immediate);
    else if (id === "highFreq") write(high.frequency, values.highFreq ?? 8000, immediate);
    else if (id === "highGain") write(high.gain, values.highGain ?? 0, immediate);
  };
  apply(true);

  return {
    kind: "eq3",
    input,
    output,
    params: [...EQ3_PARAMS],
    automationParams: {
      lowFreq: low.frequency,
      lowGain: low.gain,
      midFreq: mid.frequency,
      midGain: mid.gain,
      midQ: mid.Q,
      highFreq: high.frequency,
      highGain: high.gain,
    },
    set: (id, v) => {
      values[id] = v;
      applyOne(id, false);
    },
    get: (id) => values[id] ?? 0,
    setBypass: (b) => {
      dry.gain.setTargetAtTime(b ? 1 : 0, ctx.currentTime, 0.008);
      wet.gain.setTargetAtTime(b ? 0 : 1, ctx.currentTime, 0.008);
    },
    dispose: () => {
      input.disconnect();
      output.disconnect();
      low.disconnect();
      mid.disconnect();
      high.disconnect();
      wet.disconnect();
      dry.disconnect();
    },
  };
}
