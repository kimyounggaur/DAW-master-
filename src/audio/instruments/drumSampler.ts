import { registerVoice, type VoiceHandle } from "../voiceManager";

export interface DrumVoice {
  name: string;
  buffer?: AudioBuffer;
}

const MIN_ENVELOPE_SECONDS = 0.005;

const DEFAULT_DRUMS: {
  name: string;
  type: OscillatorType | "noise";
  freq: number;
  dur: number;
  pitchEnv?: number;
}[] = [
  { name: "Kick", type: "sine", freq: 60, dur: 0.5, pitchEnv: 80 },
  { name: "Snare", type: "noise", freq: 200, dur: 0.18 },
  { name: "HH-C", type: "noise", freq: 8000, dur: 0.04 },
  { name: "HH-O", type: "noise", freq: 8000, dur: 0.3 },
  { name: "Clap", type: "noise", freq: 1500, dur: 0.15 },
  { name: "Tom-Lo", type: "sine", freq: 100, dur: 0.4 },
  { name: "Tom-Hi", type: "sine", freq: 200, dur: 0.35 },
  { name: "Perc", type: "triangle", freq: 700, dur: 0.1 },
];

type DrumSampleBuffer = AudioBuffer | null;

interface ScheduledDrumVoice {
  readonly source: AudioScheduledSourceNode;
  readonly gain: GainNode;
  readonly startsAt: number;
  readonly endsAt: number;
  readonly cleanupNode: AudioNode | null;
}

const drumSampleBuffersPromises = new Map<
  number,
  Promise<DrumSampleBuffer[]>
>();

function loadDrumSampleBuffers(ctx: BaseAudioContext): Promise<DrumSampleBuffer[]> {
  const cached = drumSampleBuffersPromises.get(ctx.sampleRate);
  if (cached) return cached;

  const pending = Promise.all(
    DEFAULT_DRUMS.map(async (spec): Promise<DrumSampleBuffer> => {
      const fname = `${spec.name.toLowerCase().replace("-", "_")}.wav`;
      const url = `${import.meta.env.BASE_URL}samples/${fname}`;

      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const ab = await res.arrayBuffer();
        return await ctx.decodeAudioData(ab);
      } catch {
        return null;
      }
    }),
  );
  drumSampleBuffersPromises.set(ctx.sampleRate, pending);
  return pending;
}

export interface DrumSampler {
  output: GainNode;
  trigger: (row: number, velocity: number, when: number) => void;
  load: () => Promise<void>;
  dispose: () => void;
  voices: DrumVoice[];
}

function makeSynthDrum(
  ctx: BaseAudioContext,
  dest: AudioNode,
  spec: (typeof DEFAULT_DRUMS)[number],
  velocity: number,
  when: number,
): ScheduledDrumVoice {
  const gain = ctx.createGain();
  const peak = Math.max(0.0001, Math.min(1, velocity));
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(peak, when + MIN_ENVELOPE_SECONDS);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + spec.dur);
  gain.connect(dest);

  if (spec.type === "noise") {
    const sampleRate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(spec.dur * sampleRate));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let index = 0; index < length; index += 1) {
      data[index] = (Math.random() * 2 - 1) * (1 - index / length);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = spec.name === "HH-C" || spec.name === "HH-O" ? "highpass" : "lowpass";
    filter.frequency.value = spec.freq;
    source.connect(filter).connect(gain);
    return {
      source,
      gain,
      startsAt: when,
      endsAt: when + spec.dur + 0.01,
      cleanupNode: filter,
    };
  }

  const source = ctx.createOscillator();
  source.type = spec.type;
  source.frequency.setValueAtTime(spec.freq + (spec.pitchEnv ?? 0), when);
  source.frequency.exponentialRampToValueAtTime(spec.freq, when + 0.06);
  source.connect(gain);
  return {
    source,
    gain,
    startsAt: when,
    endsAt: when + spec.dur + 0.02,
    cleanupNode: null,
  };
}

function isRealtimeContext(ctx: BaseAudioContext): ctx is AudioContext {
  return !("startRendering" in ctx);
}

/** Build the same sampler/fallback graph for realtime and offline contexts. */
export function createDrumSampler(
  ctx: BaseAudioContext,
  trackId = "offline",
): DrumSampler {
  const output = ctx.createGain();
  output.gain.value = 1;
  const voices: DrumVoice[] = DEFAULT_DRUMS.map((drum) => ({ name: drum.name }));
  const managedHandles = new Set<VoiceHandle>();
  let disposed = false;
  let outputDisconnected = false;

  const disconnectOutputIfFinished = (): void => {
    if (!disposed || managedHandles.size > 0 || outputDisconnected) return;
    outputDisconnected = true;
    output.disconnect();
  };

  const startVoice = (scheduled: ScheduledDrumVoice): VoiceHandle | null => {
    if (!isRealtimeContext(ctx)) {
      scheduled.source.start(scheduled.startsAt);
      return null;
    }
    let handle: VoiceHandle | null = null;
    handle = registerVoice({
      source: scheduled.source,
      gain: scheduled.gain,
      owner: { kind: "track", trackId, id: "drum-sampler" },
      startsAt: scheduled.startsAt,
      endsAt: scheduled.endsAt,
      cleanup: () => {
        scheduled.cleanupNode?.disconnect();
        if (handle) managedHandles.delete(handle);
        disconnectOutputIfFinished();
      },
    });
    managedHandles.add(handle);
    try {
      scheduled.source.start(scheduled.startsAt);
    } catch (error) {
      handle.abort();
      throw error;
    }
    return handle;
  };

  const trigger = (row: number, velocity: number, when: number): void => {
    if (disposed) return;
    const spec = DEFAULT_DRUMS[row];
    if (!spec) return;
    const voice = voices[row];
    if (voice?.buffer) {
      const source = ctx.createBufferSource();
      source.buffer = voice.buffer;
      const gain = ctx.createGain();
      const peak = Math.max(0, Math.min(1, velocity));
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(peak, when + MIN_ENVELOPE_SECONDS);
      source.connect(gain).connect(output);
      startVoice({
        source,
        gain,
        startsAt: when,
        endsAt: when + voice.buffer.duration,
        cleanupNode: null,
      });
      return;
    }

    const scheduled = makeSynthDrum(ctx, output, spec, velocity, when);
    const handle = startVoice(scheduled);
    try {
      scheduled.source.stop(scheduled.endsAt);
    } catch (error) {
      handle?.abort();
      throw error;
    }
  };

  const load = async (): Promise<void> => {
    const buffers = await loadDrumSampleBuffers(ctx);
    if (disposed) return;
    for (let index = 0; index < buffers.length; index += 1) {
      const buffer = buffers[index];
      const voice = voices[index];
      if (buffer && voice) voice.buffer = buffer;
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const handle of [...managedHandles]) handle.stop();
    disconnectOutputIfFinished();
  };

  return { output, trigger, load, dispose, voices };
}
