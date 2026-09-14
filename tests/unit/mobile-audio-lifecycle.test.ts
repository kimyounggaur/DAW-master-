import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKGROUND_AUDIO_POLICY_KEY,
  createAudioGestureStarter,
  installMobileAudioLifecycle,
  isIOSAudioEnvironment,
  readBackgroundAudioPolicy,
  setBackgroundAudioPolicy,
  type MobileAudioEnvironment,
} from "@/audio/mobileAudioLifecycle";
import { useAudioSessionStore } from "@/state/audioSessionStore";

type StubContextState = AudioContextState | "interrupted";

class ContextStub extends EventTarget {
  constructor(public state: StubContextState = "running") {
    super();
  }

  setState(state: StubContextState): void {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

class DocumentStub extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";

  setVisibility(state: DocumentVisibilityState): void {
    this.visibilityState = state;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

class AudioSessionStub extends EventTarget {
  constructor(public state = "inactive") {
    super();
  }

  setState(state: string): void {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

function asAudioContext(context: ContextStub): AudioContext {
  return context as unknown as AudioContext;
}

function createEnvironment(options: {
  context?: ContextStub | null;
  document?: DocumentStub;
  audioSession?: AudioSessionStub;
  requiresInitialGesture?: boolean;
  resume?: () => Promise<void>;
  policy?: "pause" | "continue";
  isPlaying?: () => boolean;
}) {
  let context = options.context === undefined ? new ContextStub() : options.context;
  let readyListener: (() => void) | null = null;
  const stopReady = vi.fn();
  const document = options.document ?? new DocumentStub();
  const pausePlayback = vi.fn();
  const resume = vi.fn(
    options.resume ??
      (async () => {
        context?.setState("running");
      }),
  );
  const storage = {
    getItem: vi.fn((key: string) =>
      key === BACKGROUND_AUDIO_POLICY_KEY ? (options.policy ?? "pause") : null,
    ),
    setItem: vi.fn(),
  };
  const environment: MobileAudioEnvironment = {
    document,
    getContext: () => (context ? asAudioContext(context) : null),
    onEngineReady: (listener) => {
      readyListener = listener;
      if (context) listener();
      return stopReady;
    },
    resume,
    pausePlayback,
    isPlaying: options.isPlaying ?? (() => true),
    storage,
    ...(options.audioSession ? { audioSession: options.audioSession } : {}),
    ...(options.requiresInitialGesture === undefined
      ? {}
      : { requiresInitialGesture: options.requiresInitialGesture }),
  };
  return {
    environment,
    document,
    pausePlayback,
    resume,
    stopReady,
    setContext(next: ContextStub | null) {
      context = next;
    },
    notifyReady() {
      readyListener?.();
    },
  };
}

describe("mobile audio lifecycle", () => {
  beforeEach(() => {
    useAudioSessionStore.setState({
      needsGesture: false,
      interrupted: false,
      gestureReason: null,
      availabilityRevision: 0,
      backgroundPolicy: "pause",
    });
  });

  it("recognizes iPhones and touch-capable iPads reporting as Mac", () => {
    expect(isIOSAudioEnvironment("Mozilla iPhone", "iPhone", 1)).toBe(true);
    expect(isIOSAudioEnvironment("Mozilla", "MacIntel", 5)).toBe(true);
    expect(isIOSAudioEnvironment("Mozilla", "Win32", 10)).toBe(false);
  });

  it("persists a conservative policy and tolerates unavailable storage", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    expect(readBackgroundAudioPolicy(storage)).toBe("pause");
    setBackgroundAudioPolicy("continue", storage);
    expect(readBackgroundAudioPolicy(storage)).toBe("continue");
    expect(useAudioSessionStore.getState().backgroundPolicy).toBe("continue");

    expect(
      readBackgroundAudioPolicy({
        getItem: () => {
          throw new Error("denied");
        },
      }),
    ).toBe("pause");
    expect(() =>
      setBackgroundAudioPolicy("pause", {
        setItem: () => {
          throw new Error("quota");
        },
      }),
    ).not.toThrow();
    expect(useAudioSessionStore.getState().backgroundPolicy).toBe("pause");
  });

  it("publishes an explicit initial gesture requirement on iOS without creating a context", () => {
    const harness = createEnvironment({ context: null, requiresInitialGesture: true });
    const stop = installMobileAudioLifecycle(harness.environment);

    expect(useAudioSessionStore.getState()).toMatchObject({
      needsGesture: true,
      interrupted: false,
      gestureReason: "initial",
    });
    harness.document.setVisibility("visible");
    expect(harness.resume).not.toHaveBeenCalled();
    stop();
  });

  it("deduplicates concurrent gesture activation and resumes only the supplied context", async () => {
    const context = new ContextStub("suspended");
    let finishInit: () => void = () => undefined;
    const init = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishInit = resolve;
        }),
    );
    const resume = vi.fn(async () => context.setState("running"));
    useAudioSessionStore.getState().setGestureReason("initial");
    const start = createAudioGestureStarter({
      getContext: () => asAudioContext(context),
      init,
      resume,
    });

    const first = start();
    const second = start();
    expect(second).toBe(first);
    expect(init).toHaveBeenCalledOnce();
    finishInit();
    await first;

    expect(resume).toHaveBeenCalledOnce();
    expect(useAudioSessionStore.getState().gestureReason).toBeNull();
  });

  it("keeps the overlay available after resume failure", async () => {
    const context = new ContextStub("suspended");
    const start = createAudioGestureStarter({
      getContext: () => asAudioContext(context),
      init: vi.fn(async () => undefined),
      resume: vi.fn(async () => {
        throw new Error("resume denied");
      }),
    });

    await expect(start()).rejects.toThrow("resume denied");
    expect(useAudioSessionStore.getState()).toMatchObject({
      needsGesture: true,
      interrupted: true,
      gestureReason: "context",
    });
  });

  it("does not hide a newer audio-session interruption when activation resolves", async () => {
    const context = new ContextStub("running");
    let finishInit: () => void = () => undefined;
    const start = createAudioGestureStarter({
      getContext: () => asAudioContext(context),
      init: () =>
        new Promise<void>((resolve) => {
          finishInit = resolve;
        }),
      resume: vi.fn(async () => undefined),
    });
    useAudioSessionStore.getState().setGestureReason("initial");

    const activation = start();
    useAudioSessionStore.getState().setGestureReason("session");
    finishInit();

    await expect(activation).rejects.toThrow("오디오 세션이 중단되었습니다");
    expect(useAudioSessionStore.getState().gestureReason).toBe("session");
  });

  it("honors pause and continue background policies", () => {
    const pausing = createEnvironment({ policy: "pause" });
    const stopPausing = installMobileAudioLifecycle(pausing.environment);
    pausing.document.setVisibility("hidden");
    expect(pausing.pausePlayback).toHaveBeenCalledOnce();
    stopPausing();

    const continuing = createEnvironment({ policy: "continue" });
    const stopContinuing = installMobileAudioLifecycle(continuing.environment);
    continuing.document.setVisibility("hidden");
    expect(continuing.pausePlayback).not.toHaveBeenCalled();
    stopContinuing();
  });

  it("detects context suspension and deduplicates visible recovery", async () => {
    const context = new ContextStub("suspended");
    let finishResume: () => void = () => undefined;
    const harness = createEnvironment({
      context,
      resume: () =>
        new Promise<void>((resolve) => {
          finishResume = resolve;
        }),
    });
    const stop = installMobileAudioLifecycle(harness.environment);
    expect(useAudioSessionStore.getState().gestureReason).toBe("context");

    harness.document.setVisibility("visible");
    harness.document.setVisibility("visible");
    expect(harness.resume).toHaveBeenCalledOnce();
    context.state = "running";
    finishResume();
    await vi.waitFor(() => expect(useAudioSessionStore.getState().gestureReason).toBeNull());
    stop();
  });

  it("keeps a failed or closed context behind the recovery overlay", async () => {
    const suspended = new ContextStub("suspended");
    const failing = createEnvironment({
      context: suspended,
      resume: async () => {
        throw new Error("blocked");
      },
    });
    const stopFailing = installMobileAudioLifecycle(failing.environment);
    failing.document.setVisibility("visible");
    await vi.waitFor(() => expect(failing.resume).toHaveBeenCalledOnce());
    expect(useAudioSessionStore.getState().gestureReason).toBe("context");
    stopFailing();

    const closed = new ContextStub("closed");
    const closedHarness = createEnvironment({ context: closed });
    const stopClosed = installMobileAudioLifecycle(closedHarness.environment);
    closedHarness.document.setVisibility("visible");
    expect(closedHarness.resume).not.toHaveBeenCalled();
    expect(useAudioSessionStore.getState().gestureReason).toBe("context");
    stopClosed();
  });

  it("tracks optional audioSession interruption independently of context state", () => {
    const context = new ContextStub("running");
    const audioSession = new AudioSessionStub("active");
    const harness = createEnvironment({ context, audioSession });
    const stop = installMobileAudioLifecycle(harness.environment);

    audioSession.setState("interrupted");
    expect(useAudioSessionStore.getState()).toMatchObject({
      interrupted: true,
      gestureReason: "session",
    });
    audioSession.setState("inactive");
    expect(useAudioSessionStore.getState().gestureReason).toBe("session");
    audioSession.setState("active");
    expect(useAudioSessionStore.getState().gestureReason).toBeNull();
    stop();
  });

  it("recovers a suspended singleton context when audioSession becomes active", async () => {
    const context = new ContextStub("suspended");
    const audioSession = new AudioSessionStub("interrupted");
    const harness = createEnvironment({ context, audioSession });
    const stop = installMobileAudioLifecycle(harness.environment);
    expect(useAudioSessionStore.getState().gestureReason).toBe("session");

    audioSession.setState("active");
    await vi.waitFor(() => expect(harness.resume).toHaveBeenCalledOnce());
    expect(context.state).toBe("running");
    expect(useAudioSessionStore.getState().gestureReason).toBeNull();
    stop();
  });

  it("detaches replaced contexts and ignores late recovery after cleanup", async () => {
    const first = new ContextStub("running");
    const harness = createEnvironment({ context: first });
    const stop = installMobileAudioLifecycle(harness.environment);
    const second = new ContextStub("running");
    harness.setContext(second);
    harness.notifyReady();
    first.setState("suspended");
    expect(useAudioSessionStore.getState().gestureReason).toBeNull();
    stop();
    expect(harness.stopReady).toHaveBeenCalledOnce();

    let finishResume: () => void = () => undefined;
    const pendingContext = new ContextStub("suspended");
    const pending = createEnvironment({
      context: pendingContext,
      resume: () =>
        new Promise<void>((resolve) => {
          finishResume = resolve;
        }),
    });
    const stopPending = installMobileAudioLifecycle(pending.environment);
    pending.document.setVisibility("visible");
    stopPending();
    useAudioSessionStore.getState().setGestureReason("session");
    pendingContext.state = "running";
    finishResume();
    await Promise.resolve();
    await Promise.resolve();
    expect(useAudioSessionStore.getState().gestureReason).toBe("session");
  });
});
