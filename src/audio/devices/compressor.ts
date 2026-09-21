import type { AudioDevice, Param } from "./types";
import { t } from "@/i18n";

export const COMPRESSOR_PARAMS: readonly Param[] = [
  {
    id: "threshold",
    label: t("device.param.threshold"),
    min: -60,
    max: 0,
    default: -18,
    scale: "linear",
    unit: "dB",
  },
  { id: "ratio", label: t("device.param.ratio"), min: 1, max: 20, default: 4, scale: "linear" },
  { id: "knee", label: t("device.param.knee"), min: 0, max: 40, default: 30, scale: "linear", unit: "dB" },
  { id: "attack", label: t("device.param.attack"), min: 0, max: 1, default: 0.003, scale: "linear", unit: "s" },
  { id: "release", label: t("device.param.release"), min: 0.01, max: 1, default: 0.25, scale: "linear", unit: "s" },
  { id: "makeup", label: t("device.param.makeup"), min: 0, max: 24, default: 0, scale: "linear", unit: "dB" },
];

export function createCompressor(ctx: BaseAudioContext): AudioDevice {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  dry.gain.value = 0;
  const wet = ctx.createGain();
  wet.gain.value = 1;
  const comp = ctx.createDynamicsCompressor();
  const makeup = ctx.createGain();

  input.connect(comp);
  comp.connect(makeup);
  makeup.connect(wet);
  wet.connect(output);
  input.connect(dry);
  dry.connect(output);

  const values: Record<string, number> = {};
  for (const p of COMPRESSOR_PARAMS) values[p.id] = p.default;

  const write = (param: AudioParam, value: number, immediate: boolean) => {
    if (immediate) param.value = value;
    else param.setTargetAtTime(value, ctx.currentTime, 0.008);
  };
  const apply = (immediate: boolean) => {
    write(comp.threshold, values.threshold ?? -18, immediate);
    write(comp.ratio, values.ratio ?? 4, immediate);
    write(comp.knee, values.knee ?? 30, immediate);
    write(comp.attack, values.attack ?? 0.003, immediate);
    write(comp.release, values.release ?? 0.25, immediate);
    write(makeup.gain, Math.pow(10, (values.makeup ?? 0) / 20), immediate);
  };
  const applyOne = (id: string, immediate: boolean) => {
    if (id === "threshold") write(comp.threshold, values.threshold ?? -18, immediate);
    else if (id === "ratio") write(comp.ratio, values.ratio ?? 4, immediate);
    else if (id === "knee") write(comp.knee, values.knee ?? 30, immediate);
    else if (id === "attack") write(comp.attack, values.attack ?? 0.003, immediate);
    else if (id === "release") write(comp.release, values.release ?? 0.25, immediate);
    else if (id === "makeup")
      write(makeup.gain, Math.pow(10, (values.makeup ?? 0) / 20), immediate);
  };
  apply(true);

  return {
    kind: "compressor",
    input,
    output,
    params: [...COMPRESSOR_PARAMS],
    automationParams: {
      threshold: comp.threshold,
      ratio: comp.ratio,
      knee: comp.knee,
      attack: comp.attack,
      release: comp.release,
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
      comp.disconnect();
      makeup.disconnect();
      dry.disconnect();
      wet.disconnect();
    },
  };
}
