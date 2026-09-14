import { engine } from "../engine";
import { useProjectStore } from "@/state/projectStore";
import type { AudioDevice, Param } from "./types";
import { beatsToSeconds } from "@/model/time";

const PARAMS: Param[] = [
  { id: "timeMs", label: "Time", min: 1, max: 2000, default: 250, scale: "linear", unit: "ms" },
  { id: "sync", label: "Sync", min: 0, max: 3, default: 0, scale: "linear" }, // 0=off, 1=1/4, 2=1/8, 3=1/16
  { id: "feedback", label: "Feedback", min: 0, max: 0.95, default: 0.4, scale: "linear" },
  { id: "mix", label: "Mix", min: 0, max: 1, default: 0.3, scale: "linear" },
];

export function createDelay(ctxOverride?: BaseAudioContext): AudioDevice {
  const ctx = (ctxOverride ?? engine.ctx) as AudioContext;
  if (!ctx) throw new Error("engine not ready");
  const input = ctx.createGain();
  const output = ctx.createGain();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  const delay = ctx.createDelay(2.0);
  const fb = ctx.createGain();

  input.connect(dry);
  input.connect(delay);
  delay.connect(wet);
  delay.connect(fb);
  fb.connect(delay);
  dry.connect(output);
  wet.connect(output);

  const values: Record<string, number> = {};
  for (const p of PARAMS) values[p.id] = p.default;
  let bypassed = false;

  const write = (param: AudioParam, value: number, immediate: boolean) => {
    if (immediate) param.value = value;
    else param.setTargetAtTime(value, ctx.currentTime, 0.008);
  };
  const applyMix = (immediate: boolean) => {
    const mix = values.mix ?? 0.3;
    write(dry.gain, bypassed ? 1 : 1 - mix, immediate);
    write(wet.gain, bypassed ? 0 : mix, immediate);
  };
  const apply = (immediate: boolean) => {
    const sync = Math.round(values.sync ?? 0);
    let time = (values.timeMs ?? 250) / 1000;
    if (sync > 0) {
      const bpm = useProjectStore.getState().project.meta.bpm;
      const beats = sync === 1 ? 1 : sync === 2 ? 0.5 : 0.25;
      time = beatsToSeconds(beats, bpm);
    }
    write(delay.delayTime, Math.max(0.001, time), immediate);
    write(fb.gain, values.feedback ?? 0.4, immediate);
    applyMix(immediate);
  };
  apply(true);

  let observedBpm = useProjectStore.getState().project.meta.bpm;
  const unsubProject = useProjectStore.subscribe((state) => {
    const nextBpm = state.project.meta.bpm;
    if (nextBpm === observedBpm) return;
    observedBpm = nextBpm;
    if (Math.round(values.sync ?? 0) > 0) apply(false);
  });

  return {
    kind: "delay",
    input,
    output,
    params: PARAMS,
    set: (id, v) => { values[id] = v; apply(false); },
    get: (id) => values[id] ?? 0,
    setBypass: (b) => {
      bypassed = b;
      applyMix(false);
    },
    dispose: () => {
      unsubProject();
      input.disconnect();
      output.disconnect();
      delay.disconnect();
      fb.disconnect();
      dry.disconnect();
      wet.disconnect();
    },
  };
}
