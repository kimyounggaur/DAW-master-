import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_VOICE_FADE_MS,
  MIN_VOICE_FADE_MS,
  cancelAndHoldAtTime,
  createVoiceManager,
} from "@/audio/voiceManager";
import {
  FakeGainNode,
  createFakeAudioContext,
  type FakeAudioBufferSourceNode,
  type FakeAudioContext,
} from "../helpers/fakeAudioContext";

interface TestVoice {
  readonly source: AudioBufferSourceNode;
  readonly fakeSource: FakeAudioBufferSourceNode;
  readonly gain: GainNode;
  readonly fakeGain: FakeGainNode;
  readonly cleanup: ReturnType<typeof vi.fn>;
}

function makeVoice(context: FakeAudioContext): TestVoice {
  const source = context.createBufferSource();
  const fakeSource = context.bufferSources.at(-1);
  if (!fakeSource) throw new Error("fake source was not created");
  const gain = context.createGain();
  const cleanup = vi.fn();
  source.connect(gain);
  return {
    source,
    fakeSource,
    gain,
    fakeGain: gain as unknown as FakeGainNode,
    cleanup,
  };
}

describe("VoiceManager", () => {
  it("ramps every voice for 12ms before stopping and cleans up once", () => {
    const context = createFakeAudioContext();
    const manager = createVoiceManager();
    const voice = makeVoice(context);
    const handle = manager.register({
      source: voice.source,
      gain: voice.gain,
      owner: { kind: "track", trackId: "track-a" },
      endsAt: 10,
      cleanup: voice.cleanup,
    });
    context.advance(1);

    expect(manager.panic()).toBe(1);
    expect(voice.fakeGain.gain.calls).toEqual([
      { method: "cancelAndHoldAtTime", time: 1 },
      {
        method: "linearRampToValueAtTime",
        value: 0,
        time: 1 + DEFAULT_VOICE_FADE_MS / 1_000,
      },
    ]);
    expect(voice.fakeSource.stopCalls[0]?.when).toBeCloseTo(1.012, 10);
    expect(handle.isActive()).toBe(true);

    context.advance(DEFAULT_VOICE_FADE_MS / 1_000);
    expect(manager.collectFinished(context.currentTime)).toBe(1);
    expect(handle.isActive()).toBe(false);
    expect(voice.cleanup).toHaveBeenCalledTimes(1);
    expect(voice.fakeSource.disconnectCount).toBe(1);
    expect(voice.fakeGain.disconnectCount).toBe(1);

    voice.fakeSource.finish();
    expect(manager.collectFinished(context.currentTime)).toBe(0);
    expect(voice.cleanup).toHaveBeenCalledTimes(1);
  });

  it("limits panicTrack to matching structured track owners", () => {
    const context = createFakeAudioContext();
    const manager = createVoiceManager();
    const trackA = makeVoice(context);
    const trackB = makeVoice(context);
    const metronome = makeVoice(context);

    for (const [voice, owner] of [
      [trackA, { kind: "track", trackId: "track-a" }],
      [trackB, { kind: "track", trackId: "track-b" }],
      [metronome, { kind: "metronome" }],
    ] as const) {
      manager.register({
        source: voice.source,
        gain: voice.gain,
        owner,
        endsAt: 10,
        cleanup: voice.cleanup,
      });
    }

    expect(manager.panicTrack("track-a", 1)).toBe(1);
    expect(trackA.fakeSource.stopCalls[0]?.when).toBeCloseTo(
      MIN_VOICE_FADE_MS / 1_000,
      10,
    );
    expect(trackB.fakeSource.stopCalls).toHaveLength(0);
    expect(metronome.fakeSource.stopCalls).toHaveLength(0);
    expect(manager.activeVoiceCount()).toBe(3);
  });

  it("cancels only matching track voices scheduled at or after a boundary", () => {
    const context = createFakeAudioContext();
    const manager = createVoiceManager();
    const audibleTail = makeVoice(context);
    const obsoleteLookahead = makeVoice(context);
    const otherTrack = makeVoice(context);

    manager.register({
      source: audibleTail.source,
      gain: audibleTail.gain,
      owner: { kind: "track", trackId: "track-a" },
      startsAt: 0.5,
      endsAt: 3,
    });
    manager.register({
      source: obsoleteLookahead.source,
      gain: obsoleteLookahead.gain,
      owner: { kind: "track", trackId: "track-a" },
      startsAt: 2,
      endsAt: 4,
    });
    manager.register({
      source: otherTrack.source,
      gain: otherTrack.gain,
      owner: { kind: "track", trackId: "track-b" },
      startsAt: 2,
      endsAt: 4,
    });

    context.advance(1);
    expect(manager.panicTrackFrom("track-a", 2)).toBe(1);
    expect(audibleTail.fakeSource.stopCalls).toHaveLength(0);
    expect(obsoleteLookahead.fakeSource.stopCalls).toHaveLength(1);
    expect(otherTrack.fakeSource.stopCalls).toHaveLength(0);
  });

  it("makes per-voice stop and natural-end cleanup idempotent", () => {
    const context = createFakeAudioContext();
    const manager = createVoiceManager();
    const voice = makeVoice(context);
    const previousOnEnded = vi.fn();
    voice.source.onended = previousOnEnded;
    const handle = manager.register({
      source: voice.source,
      gain: voice.gain,
      owner: { kind: "preview", trackId: "track-a" },
      endsAt: Number.POSITIVE_INFINITY,
      cleanup: voice.cleanup,
    });

    handle.stop(8);
    handle.stop(20);
    expect(voice.fakeSource.stopCalls).toHaveLength(1);

    voice.fakeSource.finish();
    expect(previousOnEnded).toHaveBeenCalledTimes(1);
    expect(voice.cleanup).toHaveBeenCalledTimes(1);
    expect(manager.activeVoiceCount()).toBe(0);
    expect(manager.collectFinished(100)).toBe(0);
    expect(voice.cleanup).toHaveBeenCalledTimes(1);
  });

  it("aborts an unschedulable voice immediately and idempotently", () => {
    const context = createFakeAudioContext();
    const manager = createVoiceManager();
    const voice = makeVoice(context);
    const stopError = new DOMException("source never started", "InvalidStateError");
    const stop = vi
      .spyOn(voice.source, "stop")
      .mockImplementation(() => {
        throw stopError;
      });
    const handle = manager.register({
      source: voice.source,
      gain: voice.gain,
      owner: { kind: "track", trackId: "track-a" },
      startsAt: 2,
      endsAt: Number.POSITIVE_INFINITY,
      cleanup: voice.cleanup,
    });

    handle.abort();
    handle.abort();

    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith(0);
    expect(handle.isActive()).toBe(false);
    expect(manager.activeVoiceCount()).toBe(0);
    expect(voice.cleanup).toHaveBeenCalledTimes(1);
    expect(voice.fakeSource.disconnectCount).toBe(1);
    expect(voice.fakeGain.disconnectCount).toBe(1);
  });

  it("updates an open-ended voice lifetime for collector-based cleanup", () => {
    const context = createFakeAudioContext();
    const manager = createVoiceManager();
    const voice = makeVoice(context);
    const handle = manager.register({
      source: voice.source,
      gain: voice.gain,
      owner: { kind: "track", trackId: "track-a" },
      endsAt: Number.POSITIVE_INFINITY,
      cleanup: voice.cleanup,
    });

    handle.updateEndsAt(2);
    expect(manager.collectFinished(1.99)).toBe(0);
    expect(manager.collectFinished(2)).toBe(1);
    expect(voice.cleanup).toHaveBeenCalledTimes(1);
  });
});

describe("cancelAndHoldAtTime", () => {
  it("falls back to cancel plus a held setValue when unsupported", () => {
    const calls: string[] = [];
    const parameter = {
      value: 0.42,
      cancelScheduledValues: (when: number) => {
        calls.push(`cancel:${when}`);
        return parameter;
      },
      setValueAtTime: (value: number, when: number) => {
        calls.push(`set:${value}:${when}`);
        return parameter;
      },
    } as unknown as AudioParam;

    cancelAndHoldAtTime(parameter, 3);

    expect(calls).toEqual(["cancel:3", "set:0.42:3"]);
  });
});
