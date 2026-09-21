export { evaluateAutomationAt, smoothstep } from "./evaluate";
export { applyAutomationAtBeat, scheduleAutomationRange } from "./schedule";
export { installAutomationScheduler } from "./realtime";
export {
  resolveRealtimeAutomationTarget,
  getAutomationBaseValue,
  type AutomationParamBinding,
  type AutomationTargetResolver,
} from "./targets";
