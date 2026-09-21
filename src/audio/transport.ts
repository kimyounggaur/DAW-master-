import { engine } from "./engine";
import { useTransportStore } from "@/state/transportStore";
import { useProjectStore } from "@/state/projectStore";
import { createEngineClock, type AudioClock } from "./clock";
import { POSITION_UPDATE_INTERVAL_MS } from "./config";
import {
  configurePositionBus,
  publishPosition,
  resyncPosition,
  setPositionBpm,
  setPositionLoop,
  setPositionPlaying,
  setPositionPlayingAt,
} from "./positionBus";

type Cleanup = () => void;

const engineClock = createEngineClock();

let activeClock: AudioClock = engineClock;
let cancelDisplayTick: Cleanup | null = null;
let unsubTransport: Cleanup | null = null;
let unsubProject: Cleanup | null = null;
let removeVisibilityListener: Cleanup | null = null;
let active = false;

function documentIsHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function stopDisplayTicks(): void {
  cancelDisplayTick?.();
  cancelDisplayTick = null;
}

function startDisplayTicks(): void {
  if (!active || cancelDisplayTick || documentIsHidden()) return;
  cancelDisplayTick = activeClock.schedule(publishPosition, POSITION_UPDATE_INTERVAL_MS);
}

function listenForVisibility(): Cleanup {
  if (typeof document === "undefined") return () => undefined;
  const onVisibilityChange = (): void => {
    if (documentIsHidden()) {
      stopDisplayTicks();
      return;
    }
    resyncPosition();
    startDisplayTicks();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => document.removeEventListener("visibilitychange", onVisibilityChange);
}

export function startTransportClock(clock: AudioClock = engineClock): Cleanup {
  if (active) return stopTransportClock;
  active = true;
  activeClock = clock;

  const initialTransport = useTransportStore.getState();
  const initialBpm = useProjectStore.getState().project.meta.bpm;
  configurePositionBus(clock, initialBpm, initialTransport.loop, initialTransport.isPlaying);

  unsubTransport = useTransportStore.subscribe((state, previous) => {
    if (
      state.loop.enabled !== previous.loop.enabled ||
      state.loop.startBeat !== previous.loop.startBeat ||
      state.loop.endBeat !== previous.loop.endBeat
    ) {
      setPositionLoop(state.loop);
    }
    if (state.commandRevision !== previous.commandRevision) {
      if (state.lastCommand === "play") {
        if (state.playAnchor) {
          setPositionPlayingAt(state.playAnchor.ctxTime, state.playAnchor.beat);
        } else {
          setPositionPlaying(true);
        }
      } else if (state.lastCommand === "pause") {
        setPositionPlaying(false, undefined, "pause");
      } else {
        setPositionPlaying(false, 0, "stop");
      }
    } else if (state.isPlaying !== previous.isPlaying) {
      // Keep direct setState integrations working while treating an implicit
      // transition to false as a non-destructive pause.
      setPositionPlaying(state.isPlaying, undefined, "pause");
    }
  });
  unsubProject = useProjectStore.subscribe((state, previous) => {
    const nextBpm = state.project.meta.bpm;
    if (nextBpm !== previous.project.meta.bpm) setPositionBpm(nextBpm);
  });
  removeVisibilityListener = listenForVisibility();
  startDisplayTicks();
  return stopTransportClock;
}

export function stopTransportClock(): void {
  if (active) setPositionPlaying(false);
  active = false;
  stopDisplayTicks();
  unsubTransport?.();
  unsubTransport = null;
  unsubProject?.();
  unsubProject = null;
  removeVisibilityListener?.();
  removeVisibilityListener = null;
  activeClock = engineClock;
}

export async function ensureTransportRunning(): Promise<void> {
  await engine.init();
  if (!active) startTransportClock();
}
