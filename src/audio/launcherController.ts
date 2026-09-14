import { newId } from "@/lib/id";
import { beatsToSeconds } from "@/model/time";
import {
  useLauncherStore,
  type LauncherCommand,
  type LauncherTarget,
  type PendingLaunch,
} from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import {
  invalidateLauncherLookahead,
  invalidateLauncherPlayback,
} from "./clipScheduler";
import { engine } from "./engine";
import { seek } from "./positionBus";
import { getRawSchedulerBeat, resyncScheduleAhead } from "./scheduler";

const GRID_EPSILON = 1e-9;

let installedCleanup: (() => void) | null = null;
let lastQueuedCommandId = 0;

function nextGridBoundary(rawBeat: number, beatsPerBar: number): number {
  if (!Number.isFinite(beatsPerBar) || beatsPerBar <= 0) {
    throw new RangeError("beatsPerBar must be finite and greater than zero");
  }
  return (Math.floor((rawBeat + GRID_EPSILON) / beatsPerBar) + 1) * beatsPerBar;
}

function validTargets(targets: readonly LauncherTarget[]): LauncherTarget[] {
  const project = useProjectStore.getState().project;
  const trackIds = new Set(
    project.tracks
      .filter((track) => track.type !== "master")
      .map((track) => track.id),
  );

  const latest = new Map<string, LauncherTarget>();
  for (const target of targets) {
    if (!trackIds.has(target.trackId)) continue;
    if (target.clipId !== null && !project.clips[target.clipId]) continue;
    latest.set(target.trackId, target);
  }
  return [...latest.values()];
}

function activeFromPending(pending: PendingLaunch) {
  return pending.clipId === null
    ? null
    : {
        clipId: pending.clipId,
        launchedAtBeat: pending.launchAtBeat,
        launchId: pending.launchId,
      };
}

/** Commit a launch whose audible boundary passed between scheduler ticks. */
function promoteDuePending(trackId: string, rawNow: number): PendingLaunch | null {
  const launcher = useLauncherStore.getState();
  const pending = launcher.pending[trackId] ?? null;
  if (!pending || pending.launchAtBeat > rawNow + GRID_EPSILON) return pending;

  launcher.setActive(trackId, activeFromPending(pending));
  launcher.setPending(trackId, null);
  return null;
}

async function readyEngine(): Promise<void> {
  if (engine.isReady) {
    await engine.resume();
    return;
  }
  await engine.init();
}

function launchWhileStopped(targets: readonly LauncherTarget[]): void {
  seek(0);
  const launcher = useLauncherStore.getState();
  for (const target of targets) {
    launcher.setActive(
      target.trackId,
      target.clipId === null
        ? null
        : {
            clipId: target.clipId,
            launchedAtBeat: 0,
            launchId: newId(),
          },
    );
    launcher.setPending(target.trackId, null);
  }
  useTransportStore.getState().play();
}

function launchImmediately(targets: readonly LauncherTarget[]): void {
  const ctxTime = engine.currentTime;
  const rawBeat = getRawSchedulerBeat(ctxTime);
  invalidateLauncherPlayback(targets.map((target) => target.trackId));

  const launcher = useLauncherStore.getState();
  for (const target of targets) {
    launcher.setActive(
      target.trackId,
      target.clipId === null
        ? null
        : {
            clipId: target.clipId,
            launchedAtBeat: rawBeat,
            launchId: newId(),
          },
    );
    launcher.setPending(target.trackId, null);
  }
  resyncScheduleAhead(ctxTime);
}

function queueQuantizedLaunch(
  targets: readonly LauncherTarget[],
  beatsPerBar: number,
): void {
  const ctxTime = engine.currentTime;
  const rawNow = getRawSchedulerBeat(ctxTime);
  const launchAtBeat = nextGridBoundary(rawNow, beatsPerBar);
  const bpm = useProjectStore.getState().project.meta.bpm;
  const launchAtCtxTime =
    ctxTime + beatsToSeconds(launchAtBeat - rawNow, bpm);
  const launcher = useLauncherStore.getState();

  for (const target of targets) {
    const previous = promoteDuePending(target.trackId, rawNow);
    const previousCtxTime = previous
      ? ctxTime + beatsToSeconds(previous.launchAtBeat - rawNow, bpm)
      : launchAtCtxTime;
    const invalidateFrom = Math.min(previousCtxTime, launchAtCtxTime);

    launcher.setPending(target.trackId, {
      trackId: target.trackId,
      clipId: target.clipId,
      launchAtBeat,
      launchId: newId(),
    });
    invalidateLauncherLookahead(target.trackId, invalidateFrom);
  }

  // The previous horizon may already extend past the quantize boundary.
  resyncScheduleAhead(ctxTime);
}

async function executeCommand(
  command: LauncherCommand,
  shouldContinue: () => boolean,
): Promise<void> {
  await readyEngine();
  if (!shouldContinue()) return;

  if (command.type === "stop-all") {
    const targets = validTargets(
      command.trackIds.map((trackId) => ({ trackId, clipId: null })),
    );
    if (targets.length === 0) return;
    invalidateLauncherPlayback(targets.map((target) => target.trackId));
    const launcher = useLauncherStore.getState();
    for (const target of targets) {
      launcher.setActive(target.trackId, null);
      launcher.setPending(target.trackId, null);
    }
    resyncScheduleAhead(engine.currentTime);
    return;
  }

  const targets = validTargets(command.targets);
  if (targets.length === 0) return;
  if (!useTransportStore.getState().isPlaying) {
    launchWhileStopped(targets);
  } else if (command.immediate) {
    launchImmediately(targets);
  } else {
    queueQuantizedLaunch(targets, command.beatsPerBar);
  }
}

/**
 * Translate UI launcher commands into engine work. UI modules only enqueue
 * commands in launcherStore; this subscription owns all audio-side effects.
 */
export function installLauncherController(): () => void {
  installedCleanup?.();

  let active = true;
  let commandQueue = Promise.resolve();
  const enqueue = (command: LauncherCommand): void => {
    if (command.id <= lastQueuedCommandId) return;
    lastQueuedCommandId = command.id;
    commandQueue = commandQueue
      .then(async () => {
        if (!active) return;
        await executeCommand(command, () => active);
      })
      .catch((error: unknown) => {
        console.error("Failed to execute launcher command", error);
      });
  };

  const initial = useLauncherStore.getState().command;
  if (initial) enqueue(initial);
  const unsubscribe = useLauncherStore.subscribe((state, previous) => {
    if (state.command && state.command !== previous.command) {
      enqueue(state.command);
    }
  });

  const cleanup = (): void => {
    if (!active) return;
    active = false;
    unsubscribe();
    if (installedCleanup === cleanup) installedCleanup = null;
  };
  installedCleanup = cleanup;
  return cleanup;
}
