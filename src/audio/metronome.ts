import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { collectEvents } from "./clipEvents";
import { engine } from "./engine";
import { currentGeneration } from "./playbackSession";
import { scheduleDedupe } from "./scheduleDedupe";
import { addProducer, type ScheduleSegmentContext } from "./scheduler";
import { registerVoice } from "./voiceManager";
import { buildCountInClicks } from "./recording/math";

export interface ScheduledMetronomeClick {
  readonly oscillator: OscillatorNode;
  readonly gain: GainNode;
  readonly endsAt: number;
  readonly cancel: () => void;
}

function isRealtimeContext(ctx: BaseAudioContext): ctx is AudioContext {
  return !("startRendering" in ctx);
}

/** Create and schedule the identical click graph in realtime or offline. */
export function scheduleMetronomeClick(
  ctx: BaseAudioContext,
  destination: AudioNode,
  when: number,
  accent: boolean,
  ownerId = "offline",
): ScheduledMetronomeClick {
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = "sine";
  oscillator.frequency.value = accent ? 1_000 : 800;
  const attack = 0.005;
  const release = accent ? 0.045 : 0.025;
  const endsAt = when + attack + release + 0.05;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(0.5, when + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + attack + release);
  oscillator.connect(gain).connect(destination);

  const voice = isRealtimeContext(ctx)
    ? registerVoice({
        source: oscillator,
        gain,
        owner: { kind: "metronome", id: ownerId },
        startsAt: when,
        endsAt,
      })
    : null;
  try {
    oscillator.start(when);
    oscillator.stop(endsAt);
  } catch (error) {
    voice?.abort();
    oscillator.disconnect();
    gain.disconnect();
    throw error;
  }
  return {
    oscillator,
    gain,
    endsAt,
    cancel: () => voice?.stop(),
  };
}

/** Schedule a standalone count-in without changing the user's metronome setting. */
export function scheduleCountInMetronome(options: {
  readonly ctx: AudioContext;
  readonly destination: AudioNode;
  readonly startCtxTime: number;
  readonly bars: 1 | 2;
  readonly timeSig: readonly [number, number];
  readonly bpm: number;
  readonly sessionId: string;
}): ScheduledMetronomeClick[] {
  return buildCountInClicks(options).map((click, index) =>
    scheduleMetronomeClick(
      options.ctx,
      options.destination,
      click.when,
      click.accent,
      `record-count-in:${options.sessionId}:${index}`,
    ),
  );
}

function scheduleRealtimeClick(
  ctx: AudioContext,
  destination: AudioNode,
  beat: number,
  when: number,
  accent: boolean,
  generation: number,
  loopCycle: number,
): void {
  const beatKey = Math.round(beat * 1e6);
  const token = scheduleDedupe.reserve(
    {
      generation,
      source: "metronome",
      owner: "transport",
      event: `${loopCycle}:${beatKey}`,
    },
    when,
  );
  if (!token) return;

  try {
    scheduleMetronomeClick(ctx, destination, when, accent, `${loopCycle}:${beatKey}`);
  } catch (error) {
    scheduleDedupe.release(token);
    throw error;
  }
}

let installedCleanup: (() => void) | null = null;

export function installMetronome(): () => void {
  if (installedCleanup) return installedCleanup;

  const unsubscribeProducer = addProducer(
    (fromBeat, toBeat, beatToCtxTime, segment?: Readonly<ScheduleSegmentContext>) => {
      const ctx = engine.ctx;
      const destination = engine.bus;
      if (!ctx || !destination || !useTransportStore.getState().metronomeOn) return;

      const generation = segment?.generation ?? currentGeneration();
      const loopCycle = segment?.loopCycle ?? 0;
      const project = useProjectStore.getState().project;
      const events = collectEvents(project, fromBeat, toBeat, {
        includeLauncher: false,
        includeMetronome: true,
      });
      for (const event of events) {
        if (event.kind !== "metronome") continue;
        scheduleRealtimeClick(
          ctx,
          destination,
          event.beat,
          beatToCtxTime(event.beat),
          event.accent,
          generation,
          loopCycle,
        );
      }
    },
  );

  installedCleanup = () => {
    unsubscribeProducer();
    installedCleanup = null;
  };
  return installedCleanup;
}

/** @deprecated Generation-aware shared dedupe no longer has local metronome memory. */
export function resetMetronomeMemory(): void {
  // Retained until scheduler callers finish migrating to the shared lifecycle.
}
