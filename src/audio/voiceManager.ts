export const MIN_VOICE_FADE_MS = 5;
export const DEFAULT_VOICE_FADE_MS = 12;

export interface VoiceOwner {
  readonly kind: string;
  readonly trackId?: string;
  readonly clipId?: string;
  readonly id?: string;
}

export interface VoiceRegistration {
  readonly source: AudioScheduledSourceNode;
  /** A gain node dedicated to this voice and present in its signal path. */
  readonly gain: GainNode;
  readonly owner: VoiceOwner;
  /** Absolute AudioContext time at which the source begins sounding. */
  readonly startsAt?: number;
  readonly endsAt: number;
  readonly cleanup?: () => void;
}

export interface VoiceHandle {
  readonly id: number;
  readonly source: AudioScheduledSourceNode;
  readonly gain: GainNode;
  readonly owner: VoiceOwner;
  isActive(): boolean;
  stop(fadeMs?: number): void;
  /**
   * Immediately forget and disconnect a voice whose source could not be
   * scheduled. This is a failure-path escape hatch, not a UI transport stop.
   */
  abort(): void;
  updateEndsAt(endsAt: number): void;
}

interface ManagedVoice {
  readonly id: number;
  readonly source: AudioScheduledSourceNode;
  readonly gain: GainNode;
  readonly owner: VoiceOwner;
  readonly cleanup: (() => void) | null;
  readonly previousOnEnded: AudioScheduledSourceNode["onended"];
  onEnded: AudioScheduledSourceNode["onended"];
  readonly startsAt: number;
  endsAt: number;
  state: "active" | "fading" | "finished";
}

function assertEndsAt(endsAt: number): void {
  if (Number.isNaN(endsAt) || endsAt === Number.NEGATIVE_INFINITY) {
    throw new RangeError("endsAt must be a number or positive infinity");
  }
}

function assertStartsAt(startsAt: number): void {
  if (!Number.isFinite(startsAt)) {
    throw new RangeError("startsAt must be finite");
  }
}

function normalizedFadeSeconds(fadeMs: number | undefined): number {
  const requested = fadeMs ?? DEFAULT_VOICE_FADE_MS;
  if (!Number.isFinite(requested)) {
    throw new RangeError("fadeMs must be finite");
  }
  return Math.max(MIN_VOICE_FADE_MS, requested) / 1_000;
}

/** Holds the scheduled value when supported, with a safe legacy fallback. */
export function cancelAndHoldAtTime(param: AudioParam, when: number): void {
  const compatible = param as AudioParam & {
    cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
  };
  if (typeof compatible.cancelAndHoldAtTime === "function") {
    compatible.cancelAndHoldAtTime(when);
    return;
  }

  const heldValue = param.value;
  param.cancelScheduledValues(when);
  param.setValueAtTime(heldValue, when);
}

function safeDisconnect(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // A node may already have been disconnected by its owner's cleanup.
  }
}

export class VoiceManager {
  private readonly voices = new Map<number, ManagedVoice>();
  private nextVoiceId = 1;

  register(registration: VoiceRegistration): VoiceHandle {
    assertEndsAt(registration.endsAt);
    if (registration.source.context !== registration.gain.context) {
      throw new Error("voice source and gain must belong to the same context");
    }

    const startsAt = registration.startsAt ?? registration.source.context.currentTime;
    assertStartsAt(startsAt);
    if (registration.endsAt < startsAt) {
      throw new RangeError("endsAt must not precede startsAt");
    }

    const id = this.nextVoiceId;
    this.nextVoiceId += 1;
    const owner = Object.freeze({ ...registration.owner });
    const voice: ManagedVoice = {
      id,
      source: registration.source,
      gain: registration.gain,
      owner,
      cleanup: registration.cleanup ?? null,
      previousOnEnded: registration.source.onended,
      onEnded: null,
      startsAt,
      endsAt: registration.endsAt,
      state: "active",
    };

    voice.onEnded = (event) => {
      try {
        voice.previousOnEnded?.call(voice.source, event);
      } finally {
        this.finish(voice);
      }
    };
    registration.source.onended = voice.onEnded;
    this.voices.set(id, voice);

    return Object.freeze({
      id,
      source: registration.source,
      gain: registration.gain,
      owner,
      isActive: () => this.voices.get(id) === voice,
      stop: (fadeMs?: number) => {
        this.fadeOut(voice, fadeMs);
      },
      abort: () => {
        this.abort(voice);
      },
      updateEndsAt: (endsAt: number) => {
        assertEndsAt(endsAt);
        if (voice.state !== "finished") voice.endsAt = endsAt;
      },
    });
  }

  panic(fadeMs?: number): number {
    return this.fadeMatching(() => true, fadeMs);
  }

  panicTrack(trackId: string, fadeMs?: number): number {
    return this.fadeMatching(
      (voice) => voice.owner.trackId === trackId,
      fadeMs,
    );
  }

  /** Fade only voices produced by one project clip, across all occurrences. */
  panicClip(clipId: string, fadeMs?: number): number {
    return this.fadeMatching(
      (voice) => voice.owner.clipId === clipId,
      fadeMs,
    );
  }

  /** Fade only voices for a track that start at or after a lookahead boundary. */
  panicTrackFrom(
    trackId: string,
    startsAtInclusive: number,
    fadeMs?: number,
  ): number {
    assertStartsAt(startsAtInclusive);
    return this.fadeMatching(
      (voice) =>
        voice.owner.trackId === trackId &&
        voice.startsAt >= startsAtInclusive,
      fadeMs,
    );
  }

  collectFinished(nowCtx: number): number {
    if (!Number.isFinite(nowCtx) || nowCtx < 0) {
      throw new RangeError("nowCtx must be finite and non-negative");
    }

    let collected = 0;
    for (const voice of [...this.voices.values()]) {
      if (voice.endsAt > nowCtx) continue;
      if (this.finish(voice)) collected += 1;
    }
    return collected;
  }

  activeVoiceCount(): number {
    return this.voices.size;
  }

  private fadeMatching(
    predicate: (voice: ManagedVoice) => boolean,
    fadeMs: number | undefined,
  ): number {
    const fadeSeconds = normalizedFadeSeconds(fadeMs);
    let affected = 0;
    for (const voice of [...this.voices.values()]) {
      if (!predicate(voice) || voice.state !== "active") continue;
      this.fadeOutSeconds(voice, fadeSeconds);
      affected += 1;
    }
    return affected;
  }

  private fadeOut(voice: ManagedVoice, fadeMs: number | undefined): void {
    if (voice.state !== "active") return;
    this.fadeOutSeconds(voice, normalizedFadeSeconds(fadeMs));
  }

  private fadeOutSeconds(voice: ManagedVoice, fadeSeconds: number): void {
    const now = voice.gain.context.currentTime;
    if (voice.endsAt <= now) {
      this.finish(voice);
      return;
    }

    const stopAt = now + fadeSeconds;
    voice.state = "fading";
    voice.endsAt = stopAt;
    cancelAndHoldAtTime(voice.gain.gain, now);
    voice.gain.gain.linearRampToValueAtTime(0, stopAt);
    try {
      voice.source.stop(stopAt);
    } catch {
      this.finish(voice);
    }
  }

  private abort(voice: ManagedVoice): void {
    if (voice.state === "finished") return;
    try {
      voice.source.stop(voice.source.context.currentTime);
    } catch {
      // start() may have failed, in which case stop() is allowed to fail too.
    } finally {
      this.finish(voice);
    }
  }

  private finish(voice: ManagedVoice): boolean {
    if (voice.state === "finished") return false;
    voice.state = "finished";
    this.voices.delete(voice.id);
    if (voice.source.onended === voice.onEnded) {
      voice.source.onended = voice.previousOnEnded;
    }
    safeDisconnect(voice.source);
    safeDisconnect(voice.gain);
    try {
      voice.cleanup?.();
    } catch {
      // Cleanup is best-effort; one faulty voice must not block a global panic.
    }
    return true;
  }
}

export function createVoiceManager(): VoiceManager {
  return new VoiceManager();
}

export const voiceManager = createVoiceManager();

export function registerVoice(registration: VoiceRegistration): VoiceHandle {
  return voiceManager.register(registration);
}

export function panic(fadeMs?: number): number {
  return voiceManager.panic(fadeMs);
}

export function panicTrack(trackId: string, fadeMs?: number): number {
  return voiceManager.panicTrack(trackId, fadeMs);
}

export function panicClip(clipId: string, fadeMs?: number): number {
  return voiceManager.panicClip(clipId, fadeMs);
}

export function panicTrackFrom(
  trackId: string,
  startsAtInclusive: number,
  fadeMs?: number,
): number {
  return voiceManager.panicTrackFrom(trackId, startsAtInclusive, fadeMs);
}

export function collectFinished(nowCtx: number): number {
  return voiceManager.collectFinished(nowCtx);
}

export function activeVoiceCount(): number {
  return voiceManager.activeVoiceCount();
}
