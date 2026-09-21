import { engine } from "@/audio/engine";
import { getPositionBeats, subscribePositionDiscontinuity } from "@/audio/positionBus";
import { addProducer, resyncScheduleAhead } from "@/audio/scheduler";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { applyAutomationAtBeat, scheduleAutomationRange } from "./schedule";
import { getAutomationBaseValue, resolveRealtimeAutomationTarget } from "./targets";
import { automationTargetKey } from "@/model/automation";
import type { Project } from "@/model/project";

/**
 * Captures only graph identity that can change while an automation lane keeps
 * the same immutable array reference (notably retargeting a send).
 */
export function automationBindingTopologyKey(project: Readonly<Project>): string {
  return project.automation
    .filter((lane) => lane.points.length > 0)
    .map((lane) => {
      const target = lane.target;
      const track = project.tracks.find((candidate) => candidate.id === target.trackId);
      if (!track) return `${automationTargetKey(target)}:missing-track`;
      if (target.kind === "trackSend") {
        const send = track.mixer.sends[target.sendIndex ?? -1];
        return `${automationTargetKey(target)}:${send?.targetTrackId ?? "missing-send"}`;
      }
      if ("deviceId" in target) {
        const device = track.devices.find((candidate) => candidate.id === target.deviceId);
        return `${automationTargetKey(target)}:${device?.kind ?? "missing-device"}`;
      }
      return `${automationTargetKey(target)}:${track.type}`;
    })
    .sort()
    .join("|");
}

export function installAutomationScheduler(): () => void {
  let scheduledGeneration = new WeakMap<AudioParam, number>();
  const reset = (): void => {
    scheduledGeneration = new WeakMap<AudioParam, number>();
  };
  const applyStopped = (): void => {
    if (useTransportStore.getState().isPlaying || !engine.ctx) return;
    applyAutomationAtBeat(
      useProjectStore.getState().project,
      getPositionBeats(),
      engine.ctx.currentTime,
      resolveRealtimeAutomationTarget,
    );
  };
  const removeProducer = addProducer((fromBeat, toBeat, beatToTime, context) => {
    const project = useProjectStore.getState().project;
    scheduleAutomationRange(
      project,
      fromBeat,
      toBeat,
      beatToTime,
      resolveRealtimeAutomationTarget,
      {
        cancelExisting: (_lane, param) => {
          const prior = scheduledGeneration.get(param);
          scheduledGeneration.set(param, context.generation);
          return prior !== context.generation;
        },
      },
    );
  });
  let previousAutomation = useProjectStore.getState().project.automation;
  let previousTopology = automationBindingTopologyKey(useProjectStore.getState().project);
  const removeProject = useProjectStore.subscribe((state) => {
    const nextTopology = automationBindingTopologyKey(state.project);
    if (state.project.automation === previousAutomation && nextTopology === previousTopology) {
      return;
    }
    const previous = previousAutomation;
    previousAutomation = state.project.automation;
    previousTopology = nextTopology;
    if (engine.ctx) {
      const nextKeys = new Set(
        state.project.automation
          .filter((lane) => lane.points.length > 0)
          .map((lane) => automationTargetKey(lane.target)),
      );
      for (const removed of previous) {
        if (removed.points.length === 0) continue;
        if (nextKeys.has(automationTargetKey(removed.target))) continue;
        const value = getAutomationBaseValue(removed.target, state.project);
        const binding = resolveRealtimeAutomationTarget(removed.target, state.project);
        if (value === undefined || !binding) continue;
        binding.param.cancelScheduledValues(engine.ctx.currentTime);
        binding.param.setValueAtTime(binding.mapValue(value), engine.ctx.currentTime);
      }
    }
    reset();
    if (useTransportStore.getState().isPlaying) resyncScheduleAhead();
    else applyStopped();
  });
  const removeDiscontinuity = subscribePositionDiscontinuity(() => {
    reset();
    applyStopped();
  });
  const removeReady = engine.onReady(applyStopped);
  applyStopped();
  return () => {
    removeProducer();
    removeProject();
    removeDiscontinuity();
    removeReady();
    reset();
  };
}
