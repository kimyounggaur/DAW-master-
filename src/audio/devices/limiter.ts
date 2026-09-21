import type { AudioDevice, Param } from "./types";
import { t } from "@/i18n";

export const LIMITER_PARAMS: readonly Param[] = [
  {
    id: "threshold",
    label: t("device.param.threshold"),
    min: -24,
    max: 0,
    default: -1,
    scale: "linear",
    unit: "dB",
  },
];

export function createLimiter(ctx: BaseAudioContext): AudioDevice {
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  dry.gain.value = 0;
  const wet = ctx.createGain();
  wet.gain.value = 1;
  const comp = ctx.createDynamicsCompressor();
  comp.knee.value = 0;
  comp.ratio.value = 20;
  comp.attack.value = 0.001;
  comp.release.value = 0.05;

  input.connect(comp);
  comp.connect(wet);
  wet.connect(output);
  input.connect(dry);
  dry.connect(output);

  const values: Record<string, number> = {};
  for (const p of LIMITER_PARAMS) values[p.id] = p.default;

  const apply = (immediate: boolean) => {
    const value = values.threshold ?? -1;
    if (immediate) comp.threshold.value = value;
    else comp.threshold.setTargetAtTime(value, ctx.currentTime, 0.008);
  };
  apply(true);

  return {
    kind: "limiter",
    input,
    output,
    params: [...LIMITER_PARAMS],
    automationParams: { threshold: comp.threshold },
    set: (id, v) => {
      values[id] = v;
      apply(false);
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
      dry.disconnect();
      wet.disconnect();
    },
  };
}
