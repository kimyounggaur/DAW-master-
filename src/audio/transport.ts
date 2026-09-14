import { engine } from "./engine";
import { useTransportStore } from "@/state/transportStore";
import { useProjectStore } from "@/state/projectStore";
import { secondsToBeats } from "@/model/time";
import { createEngineClock, type AudioClock } from "./clock";

type Cleanup = () => void;

const TRANSPORT_INTERVAL_MS = 1_000 / 60;
const engineClock = createEngineClock();

let cancelTick: Cleanup | null = null;
let lastCtxTime = 0;
let lastBpm = 120;
let unsubStore: Cleanup | null = null;
let active = false;

function tick(clock: AudioClock): void {
  if (!active) return;
  const now = clock.now();
  const dt = now - lastCtxTime;
  lastCtxTime = now;

  const t = useTransportStore.getState();
  if (t.isPlaying) {
    const beatsAdvance = secondsToBeats(dt, lastBpm);
    let next = t.positionBeats + beatsAdvance;
    if (t.loop.enabled && next >= t.loop.endBeat) {
      next = t.loop.startBeat + ((next - t.loop.startBeat) % (t.loop.endBeat - t.loop.startBeat));
    }
    useTransportStore.setState({ positionBeats: next });
  }
}

export function startTransportClock(clock: AudioClock = engineClock): Cleanup {
  if (active) return stopTransportClock;
  active = true;
  lastCtxTime = clock.now();
  lastBpm = useProjectStore.getState().project.meta.bpm;
  unsubStore = useProjectStore.subscribe((s) => {
    lastBpm = s.project.meta.bpm;
  });
  cancelTick = clock.schedule(() => tick(clock), TRANSPORT_INTERVAL_MS);
  return stopTransportClock;
}

export function stopTransportClock(): void {
  active = false;
  cancelTick?.();
  cancelTick = null;
  unsubStore?.();
  unsubStore = null;
}

export async function ensureTransportRunning(): Promise<void> {
  await engine.init();
  if (!active) startTransportClock();
}
