import { engine } from "@/audio/engine";
import { getOrCreateTrackNode } from "@/audio/tracks/trackGraph";
import { registerVoice, type VoiceHandle } from "@/audio/voiceManager";

const ATTACK_SECONDS = 0.005;
const RELEASE_MS = 8;
export const MAX_PREVIEW_MS = 150;

export interface NotePreviewHandle {
  stop: () => void;
}

function pitchToFrequency(pitch: number): number {
  return 440 * Math.pow(2, (pitch - 69) / 12);
}

/**
 * Starts a short, VoiceManager-owned audition voice routed through the track.
 * The caller may release it earlier, while the timeout is a hard safety cap.
 */
export async function startNotePreview(
  trackId: string,
  pitch: number,
  velocity = 0.75,
  maxDurationMs = MAX_PREVIEW_MS,
): Promise<NotePreviewHandle | null> {
  await engine.init();
  const ctx = engine.ctx;
  const trackNode = getOrCreateTrackNode(trackId);
  if (!ctx || !trackNode) return null;

  const now = ctx.currentTime;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = "triangle";
  oscillator.frequency.setValueAtTime(pitchToFrequency(pitch), now);
  const peak = Math.max(0, Math.min(1, velocity)) * 0.22;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(peak, now + ATTACK_SECONDS);
  oscillator.connect(gain).connect(trackNode.input);

  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let voice: VoiceHandle | null = null;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    voice?.stop(RELEASE_MS);
  };

  voice = registerVoice({
    source: oscillator,
    gain,
    owner: { kind: "preview", trackId, id: `piano-${pitch}` },
    startsAt: now,
    endsAt: Number.POSITIVE_INFINITY,
  });
  try {
    oscillator.start(now);
  } catch (error) {
    voice.abort();
    throw error;
  }

  const duration = Math.max(1, Math.min(MAX_PREVIEW_MS, maxDurationMs));
  timer = setTimeout(stop, duration);
  return { stop };
}

