import { engine } from "./engine";
import { t } from "@/i18n";
import {
  useAudioSessionStore,
  type AudioGestureReason,
  type BackgroundPlaybackPolicy,
} from "@/state/audioSessionStore";
import { useTransportStore } from "@/state/transportStore";

export const BACKGROUND_AUDIO_POLICY_KEY = "flowdaw.background-audio-policy";

interface AudioSessionLike extends EventTarget {
  state?: string;
}

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: AudioSessionLike;
}

type AudioPolicyStorage = Pick<Storage, "getItem" | "setItem">;

export interface AudioGestureTarget {
  getContext: () => AudioContext | null;
  init: () => Promise<void>;
  resume: () => Promise<void>;
}

export interface MobileAudioEnvironment {
  document: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  getContext: () => AudioContext | null;
  onEngineReady: (listener: () => void) => () => void;
  resume: () => Promise<void>;
  pausePlayback: () => void;
  isPlaying: () => boolean;
  audioSession?: AudioSessionLike;
  requiresInitialGesture?: boolean;
  storage?: AudioPolicyStorage | null;
}

function browserStorage(): AudioPolicyStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function isIOSAudioEnvironment(
  userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent,
  platform = typeof navigator === "undefined" ? "" : navigator.platform,
  maxTouchPoints = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints,
): boolean {
  return /iPad|iPhone|iPod/i.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1);
}

export function readBackgroundAudioPolicy(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): BackgroundPlaybackPolicy {
  try {
    return storage?.getItem(BACKGROUND_AUDIO_POLICY_KEY) === "continue" ? "continue" : "pause";
  } catch {
    return "pause";
  }
}

export function setBackgroundAudioPolicy(
  value: BackgroundPlaybackPolicy,
  storage: Pick<Storage, "setItem"> | null = browserStorage(),
): void {
  useAudioSessionStore.getState().setBackgroundPolicy(value);
  try {
    storage?.setItem(BACKGROUND_AUDIO_POLICY_KEY, value);
  } catch {
    // The setting remains valid for this session when persistent storage is unavailable.
  }
}

function audioContextState(context: AudioContext | null): string {
  return context ? String(context.state) : "uninitialized";
}

function contextCanResume(context: AudioContext | null): boolean {
  const state = audioContextState(context);
  return state === "suspended" || state === "interrupted";
}

function contextIsRunning(context: AudioContext | null): boolean {
  return audioContextState(context) === "running";
}

async function resumeEngineContext(): Promise<void> {
  const context = engine.ctx;
  if (contextCanResume(context)) await context?.resume();
}

function defaultEnvironment(): MobileAudioEnvironment {
  const audioSession = (navigator as NavigatorWithAudioSession).audioSession;
  return {
    document,
    getContext: () => engine.ctx,
    onEngineReady: (listener) => engine.onReady(listener),
    resume: resumeEngineContext,
    pausePlayback: () => useTransportStore.getState().pause(),
    isPlaying: () => useTransportStore.getState().isPlaying,
    requiresInitialGesture: isIOSAudioEnvironment(),
    storage: browserStorage(),
    ...(audioSession ? { audioSession } : {}),
  };
}

/**
 * Create a gesture-bound, single-flight activation function. The target owns the
 * existing singleton context; this helper never constructs an AudioContext.
 */
export function createAudioGestureStarter(target: AudioGestureTarget): () => Promise<void> {
  let inFlight: Promise<void> | null = null;

  return (): Promise<void> => {
    if (inFlight) return inFlight;
    const revisionAtStart = useAudioSessionStore.getState().availabilityRevision;
    const attempt = (async () => {
      try {
        await target.init();
        if (!contextIsRunning(target.getContext())) await target.resume();
        if (!contextIsRunning(target.getContext())) {
          throw new Error(t("audio.startFailedSettings"));
        }

        const current = useAudioSessionStore.getState();
        const newerSessionInterruption =
          current.availabilityRevision !== revisionAtStart && current.gestureReason === "session";
        if (newerSessionInterruption) {
          throw new Error(t("audio.sessionInterruptedRetry"));
        }
        current.setGestureReason(null);
      } catch (cause) {
        const current = useAudioSessionStore.getState();
        if (current.gestureReason === null) current.setGestureReason("context");
        throw cause;
      }
    })();
    const tracked = attempt.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  };
}

const startSingletonAudioFromGesture = createAudioGestureStarter({
  getContext: () => engine.ctx,
  init: () => engine.init(),
  resume: resumeEngineContext,
});

export function startAudioFromGesture(): Promise<void> {
  return startSingletonAudioFromGesture();
}

/**
 * Bridge non-standard iOS audio-session interruptions and document visibility
 * to the existing singleton engine. It never creates an AudioContext.
 */
export function installMobileAudioLifecycle(
  environment: MobileAudioEnvironment = defaultEnvironment(),
): () => void {
  const storage = environment.storage === undefined ? browserStorage() : environment.storage;
  useAudioSessionStore.getState().setBackgroundPolicy(readBackgroundAudioPolicy(storage));

  let disposed = false;
  let context: AudioContext | null = null;
  let hasSeenContext = false;
  let sessionInterrupted = environment.audioSession?.state === "interrupted";
  let resumeInFlight: Promise<void> | null = null;
  const requiresInitialGesture = environment.requiresInitialGesture ?? false;

  const deriveGestureReason = (): AudioGestureReason => {
    if (sessionInterrupted) return "session";
    const current = environment.getContext();
    if (!current) {
      if (hasSeenContext) return "context";
      return requiresInitialGesture ? "initial" : null;
    }
    return contextIsRunning(current) ? null : "context";
  };

  const publishContextState = (): void => {
    if (disposed) return;
    useAudioSessionStore.getState().setGestureReason(deriveGestureReason());
  };

  const detachContext = (): void => {
    context?.removeEventListener("statechange", publishContextState);
    context = null;
  };

  const attachContext = (): void => {
    if (disposed) return;
    const next = environment.getContext();
    if (next === context) {
      publishContextState();
      return;
    }
    detachContext();
    context = next;
    if (context) hasSeenContext = true;
    context?.addEventListener("statechange", publishContextState);
    publishContextState();
  };

  const recoverExistingContext = (): void => {
    if (disposed || environment.document.visibilityState === "hidden") return;
    if (!contextCanResume(environment.getContext())) {
      publishContextState();
      return;
    }
    if (resumeInFlight) return;

    const attempt = environment.resume();
    const tracked = attempt
      .then(() => {
        if (disposed) return;
        attachContext();
      })
      .catch(() => {
        if (disposed) return;
        publishContextState();
      })
      .finally(() => {
        if (resumeInFlight === tracked) resumeInFlight = null;
      });
    resumeInFlight = tracked;
  };

  const onVisibilityChange = (): void => {
    if (environment.document.visibilityState === "hidden") {
      if (useAudioSessionStore.getState().backgroundPolicy === "pause" && environment.isPlaying()) {
        environment.pausePlayback();
      }
      return;
    }
    recoverExistingContext();
  };

  const onAudioSessionState = (): void => {
    const state = environment.audioSession?.state;
    if (state === "interrupted") sessionInterrupted = true;
    else if (state === "active") sessionInterrupted = false;
    publishContextState();
    if (!sessionInterrupted && state === "active") {
      recoverExistingContext();
    }
  };

  const stopReady = environment.onEngineReady(attachContext);
  environment.document.addEventListener("visibilitychange", onVisibilityChange);
  environment.audioSession?.addEventListener("statechange", onAudioSessionState);
  attachContext();

  return () => {
    disposed = true;
    stopReady();
    detachContext();
    environment.document.removeEventListener("visibilitychange", onVisibilityChange);
    environment.audioSession?.removeEventListener("statechange", onAudioSessionState);
  };
}
