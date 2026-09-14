import {
  cancelAndHoldAtTime,
  registerVoice,
  type VoiceHandle,
} from "../voiceManager";

export interface SimpleSynth {
  output: GainNode;
  noteOn: (pitch: number, velocity: number, when: number) => void;
  noteOff: (pitch: number, when: number) => void;
  setParam: (name: string, val: number) => void;
  dispose: () => void;
}

const MAX_VOICES = 16;
const MIN_ENVELOPE_SECONDS = 0.005;
const VOICE_STEAL_FADE_MS = 8;

interface Voice {
  pitch: number;
  osc: OscillatorNode;
  filter: BiquadFilterNode;
  amp: GainNode;
  handle: InstrumentVoiceHandle;
  startedAt: number;
  releaseAt: number | null;
}

type InstrumentVoiceHandle = Pick<
  VoiceHandle,
  "abort" | "stop" | "updateEndsAt"
>;

const DEFAULT_PARAMS = {
  waveform: 0, // 0:saw 1:square 2:triangle 3:sine
  attack: 0.01,
  decay: 0.2,
  sustain: 0.6,
  release: 0.3,
  cutoff: 4000,
  resonance: 0.5,
  detune: 0,
};

const WAVEFORMS: OscillatorType[] = ["sawtooth", "square", "triangle", "sine"];

function pitchToFreq(pitch: number, detune: number): number {
  return 440 * Math.pow(2, (pitch + detune / 100 - 69) / 12);
}

function shapeVelocity(velocity: number): number {
  const normalized = Math.max(0, Math.min(1, velocity));
  return Math.pow(normalized, 1.5);
}

function isRealtimeContext(ctx: BaseAudioContext): ctx is AudioContext {
  return !("startRendering" in ctx);
}

/** Build the same synth graph for realtime and offline rendering contexts. */
export function createSimpleSynth(
  ctx: BaseAudioContext,
  trackId = "offline",
): SimpleSynth {
  const output = ctx.createGain();
  output.gain.value = 0.3;

  const params: Record<string, number> = { ...DEFAULT_PARAMS };
  const voices: Voice[] = [];
  const managedHandles = new Set<InstrumentVoiceHandle>();
  let disposed = false;
  let outputDisconnected = false;

  const disconnectOutputIfFinished = (): void => {
    if (!disposed || managedHandles.size > 0 || outputDisconnected) return;
    outputDisconnected = true;
    output.disconnect();
  };

  const removeLocalVoice = (osc: OscillatorNode): void => {
    const index = voices.findIndex((voice) => voice.osc === osc);
    if (index >= 0) voices.splice(index, 1);
  };

  function makeVoice(pitch: number, velocity: number, when: number): Voice {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    const wfIdx = Math.max(0, Math.min(3, Math.floor(params.waveform ?? 0)));
    const attack = Math.max(MIN_ENVELOPE_SECONDS, params.attack ?? 0.01);
    const decay = Math.max(MIN_ENVELOPE_SECONDS, params.decay ?? 0.2);
    const sustain = Math.max(0, Math.min(1, params.sustain ?? 0.6));
    const shapedVelocity = shapeVelocity(velocity);

    osc.type = WAVEFORMS[wfIdx] ?? "sawtooth";
    osc.frequency.value = pitchToFreq(pitch, params.detune ?? 0);
    filter.type = "lowpass";
    filter.frequency.value = params.cutoff ?? 4000;
    filter.Q.value = params.resonance ?? 0.5;
    amp.gain.setValueAtTime(0, when);
    amp.gain.linearRampToValueAtTime(shapedVelocity, when + attack);
    amp.gain.linearRampToValueAtTime(
      shapedVelocity * sustain,
      when + attack + decay,
    );
    osc.connect(filter).connect(amp).connect(output);

    let handle: InstrumentVoiceHandle | null = null;
    const cleanup = (): void => {
      removeLocalVoice(osc);
      filter.disconnect();
      if (handle) managedHandles.delete(handle);
      disconnectOutputIfFinished();
    };
    if (isRealtimeContext(ctx)) {
      handle = registerVoice({
        source: osc,
        gain: amp,
        owner: { kind: "track", trackId, id: "simple-synth" },
        startsAt: when,
        endsAt: Number.POSITIVE_INFINITY,
        cleanup,
      });
    } else {
      let active = true;
      const finish = (): void => {
        if (!active) return;
        active = false;
        osc.disconnect();
        amp.disconnect();
        cleanup();
      };
      osc.onended = finish;
      handle = {
        stop: (fadeMs = VOICE_STEAL_FADE_MS) => {
          if (!active) return;
          const stopAt = ctx.currentTime + Math.max(5, fadeMs) / 1_000;
          cancelAndHoldAtTime(amp.gain, ctx.currentTime);
          amp.gain.linearRampToValueAtTime(0, stopAt);
          try {
            osc.stop(stopAt);
          } catch {
            finish();
          }
        },
        abort: finish,
        updateEndsAt: () => undefined,
      };
    }
    managedHandles.add(handle);
    try {
      osc.start(when);
    } catch (error) {
      handle.abort();
      throw error;
    }
    return {
      pitch,
      osc,
      filter,
      amp,
      handle,
      startedAt: when,
      releaseAt: null,
    };
  }

  function stealOldest(): void {
    if (voices.length < MAX_VOICES) return;
    let oldestIndex = 0;
    for (let index = 1; index < voices.length; index += 1) {
      const candidate = voices[index];
      const oldest = voices[oldestIndex];
      if (candidate && oldest && candidate.startedAt < oldest.startedAt) {
        oldestIndex = index;
      }
    }
    const [oldest] = voices.splice(oldestIndex, 1);
    oldest?.handle.stop(VOICE_STEAL_FADE_MS);
  }

  const noteOn: SimpleSynth["noteOn"] = (pitch, velocity, when) => {
    if (disposed) return;
    stealOldest();
    voices.push(makeVoice(pitch, velocity, when));
  };

  const noteOff: SimpleSynth["noteOff"] = (pitch, when) => {
    if (disposed) return;
    let voice: Voice | null = null;
    for (const candidate of voices) {
      if (candidate.pitch !== pitch || candidate.releaseAt !== null) continue;
      if (!voice || candidate.startedAt < voice.startedAt) voice = candidate;
    }
    if (!voice) return;

    const releaseStart = Math.max(ctx.currentTime, when);
    const release = Math.max(MIN_ENVELOPE_SECONDS, params.release ?? 0.3);
    const releaseEnd = releaseStart + release;
    voice.releaseAt = releaseStart;
    cancelAndHoldAtTime(voice.amp.gain, releaseStart);
    voice.amp.gain.linearRampToValueAtTime(0, releaseEnd);
    voice.handle.updateEndsAt(releaseEnd);
    try {
      voice.osc.stop(releaseEnd);
    } catch {
      voice.handle.stop();
    }
  };

  const setParam: SimpleSynth["setParam"] = (name, val) => {
    params[name] = val;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    voices.length = 0;
    for (const handle of [...managedHandles]) handle.stop();
    disconnectOutputIfFinished();
  };

  return { output, noteOn, noteOff, setParam, dispose };
}

export { DEFAULT_PARAMS as DEFAULT_SYNTH_PARAMS };
