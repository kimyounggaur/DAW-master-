import type { AudioDevice, AudioDeviceFactoryOptions, Param } from "./types";
import { createEq3, EQ3_PARAMS } from "./eq3";
import { createCompressor, COMPRESSOR_PARAMS } from "./compressor";
import { createDelay, DELAY_PARAMS } from "./delay";
import { createReverb, REVERB_PARAMS } from "./reverb";
import { createLimiter, LIMITER_PARAMS } from "./limiter";
import { t } from "@/i18n";

type Factory = (ctx: BaseAudioContext, options?: AudioDeviceFactoryOptions) => AudioDevice;

const FACTORIES: Record<string, Factory> = {
  eq3: createEq3,
  compressor: createCompressor,
  delay: createDelay,
  reverb: createReverb,
  limiter: createLimiter,
};

const PARAM_SCHEMAS: Record<string, readonly Param[]> = {
  eq3: EQ3_PARAMS,
  compressor: COMPRESSOR_PARAMS,
  delay: DELAY_PARAMS,
  reverb: REVERB_PARAMS,
  limiter: LIMITER_PARAMS,
};

const SCHEDULABLE_PARAM_IDS: Readonly<Record<string, readonly string[]>> = {
  eq3: ["lowFreq", "lowGain", "midFreq", "midGain", "midQ", "highFreq", "highGain"],
  compressor: ["threshold", "ratio", "knee", "attack", "release"],
  delay: ["feedback"],
  reverb: [],
  limiter: ["threshold"],
};

export const DEVICE_KINDS = Object.keys(FACTORIES);

export const DEVICE_LABELS: Record<string, string> = {
  eq3: t("device.eq3"),
  compressor: t("device.compressor"),
  delay: t("device.delay"),
  reverb: t("device.reverb"),
  limiter: t("device.limiter"),
};

export function createDevice(
  kind: string,
  ctx: BaseAudioContext,
  options?: AudioDeviceFactoryOptions,
): AudioDevice | null {
  const f = FACTORIES[kind];
  if (!f) return null;
  return f(ctx, options);
}

export function getDeviceParams(kind: string): readonly Param[] {
  return PARAM_SCHEMAS[kind] ?? [];
}

export function getSchedulableDeviceParams(kind: string): readonly Param[] {
  const safeIds = new Set(SCHEDULABLE_PARAM_IDS[kind] ?? []);
  return getDeviceParams(kind).filter((param) => safeIds.has(param.id));
}
