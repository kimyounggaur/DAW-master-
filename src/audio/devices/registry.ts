import type {
  AudioDevice,
  AudioDeviceFactoryOptions,
  Param,
} from "./types";
import { createEq3, EQ3_PARAMS } from "./eq3";
import { createCompressor, COMPRESSOR_PARAMS } from "./compressor";
import { createDelay, DELAY_PARAMS } from "./delay";
import { createReverb, REVERB_PARAMS } from "./reverb";
import { createLimiter, LIMITER_PARAMS } from "./limiter";

type Factory = (
  ctx: BaseAudioContext,
  options?: AudioDeviceFactoryOptions,
) => AudioDevice;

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

export const DEVICE_KINDS = Object.keys(FACTORIES);

export const DEVICE_LABELS: Record<string, string> = {
  eq3: "EQ3",
  compressor: "Compressor",
  delay: "Delay",
  reverb: "Reverb",
  limiter: "Limiter",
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
