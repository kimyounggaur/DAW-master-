import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanupPlayback,
  handlePlaybackDiscontinuity,
} from "@/audio/playbackLifecycle";
import {
  currentGeneration,
  currentGenerationReason,
  type PlaybackGenerationReason,
} from "@/audio/playbackSession";
import {
  configurePositionBus,
  publishPosition,
  setPositionProjectLoaded,
  subscribePosition,
  subscribePositionDiscontinuity,
  type PositionDiscontinuityEvent,
  type PositionDiscontinuity,
} from "@/audio/positionBus";
import { createManualClock } from "@/audio/clock";
import { scheduleDedupe } from "@/audio/scheduleDedupe";
import { panic } from "@/audio/voiceManager";
import { useLauncherStore } from "@/state/launcherStore";

vi.mock("@/audio/scheduleDedupe", () => ({
  scheduleDedupe: { clear: vi.fn() },
}));

vi.mock("@/audio/voiceManager", () => ({
  panic: vi.fn(),
}));

interface PolicyCase {
  readonly reason: PositionDiscontinuity;
  readonly generationReason: PlaybackGenerationReason;
  readonly shouldPanic: boolean;
}

const policyCases: readonly PolicyCase[] = [
  { reason: "play", generationReason: "play", shouldPanic: false },
  { reason: "pause", generationReason: "pause", shouldPanic: true },
  { reason: "stop", generationReason: "stop", shouldPanic: true },
  { reason: "seek", generationReason: "seek", shouldPanic: true },
  { reason: "bpm", generationReason: "tempo-change", shouldPanic: true },
  { reason: "loop", generationReason: "loop-change", shouldPanic: true },
  {
    reason: "project-load",
    generationReason: "project-load",
    shouldPanic: true,
  },
];

describe("playback lifecycle", () => {
  beforeEach(() => {
    vi.mocked(scheduleDedupe.clear).mockReset();
    vi.mocked(panic).mockReset();
    useLauncherStore.getState().clear();
  });

  it.each(policyCases)(
    "centralizes the $reason discontinuity policy",
    ({ reason, generationReason, shouldPanic }) => {
      const generationBefore = currentGeneration();
      const resync = vi.fn();

      handlePlaybackDiscontinuity(
        { reason, ctxTime: 4.25, beat: 12 },
        resync,
      );

      expect(currentGeneration()).toBe(generationBefore + 1);
      expect(currentGenerationReason()).toBe(generationReason);
      expect(scheduleDedupe.clear).toHaveBeenCalledTimes(1);
      expect(panic).toHaveBeenCalledTimes(shouldPanic ? 1 : 0);
      expect(resync).toHaveBeenCalledOnce();
      expect(resync).toHaveBeenCalledWith(4.25, reason);
    },
  );

  it("resyncs visibility without changing generation or clearing audio state", () => {
    const generationBefore = currentGeneration();
    const resync = vi.fn();

    handlePlaybackDiscontinuity(
      { reason: "visibility", ctxTime: 4.25, beat: 12 },
      resync,
    );

    expect(currentGeneration()).toBe(generationBefore);
    expect(scheduleDedupe.clear).not.toHaveBeenCalled();
    expect(panic).not.toHaveBeenCalled();
    expect(resync).toHaveBeenCalledWith(4.25, "visibility");
  });

  it.each(["play", "seek", "bpm", "loop"] as const)(
    "rebases active launches and discards pending work on a $reason epoch",
    (reason) => {
      useLauncherStore.setState({
        active: {
          drums: {
            clipId: "clip-a",
            launchedAtBeat: 64,
            launchId: "launch-a",
          },
          empty: null,
        },
        pending: {
          drums: {
            trackId: "drums",
            clipId: "clip-b",
            launchAtBeat: 68,
            launchId: "obsolete",
          },
        },
      });

      handlePlaybackDiscontinuity(
        { reason, ctxTime: 4.25, beat: 12 },
        vi.fn(),
      );

      expect(useLauncherStore.getState().active).toEqual({
        drums: {
          clipId: "clip-a",
          launchedAtBeat: 12,
          launchId: "launch-a",
        },
      });
      expect(useLauncherStore.getState().pending).toEqual({});
    },
  );

  it.each(["stop", "project-load"] as const)(
    "clears launcher state on a $reason epoch",
    (reason) => {
      useLauncherStore.setState({
        active: {
          drums: {
            clipId: "clip-a",
            launchedAtBeat: 8,
            launchId: "launch-a",
          },
        },
        pending: {
          drums: {
            trackId: "drums",
            clipId: "clip-b",
            launchAtBeat: 12,
            launchId: "obsolete",
          },
        },
      });

      handlePlaybackDiscontinuity(
        { reason, ctxTime: 4.25, beat: 0 },
        vi.fn(),
      );

      expect(useLauncherStore.getState().active).toEqual({});
      expect(useLauncherStore.getState().pending).toEqual({});
    },
  );

  it("does not mutate playback lifecycle state on an ordinary display tick", () => {
    const clock = createManualClock();
    configurePositionBus(
      clock,
      120,
      { enabled: false, startBeat: 0, endBeat: 4 },
      true,
    );
    const listener = vi.fn();
    const unsubscribe = subscribePosition(listener);
    const generationBefore = currentGeneration();
    vi.mocked(scheduleDedupe.clear).mockReset();
    vi.mocked(panic).mockReset();

    clock.advance(1 / 60);
    publishPosition();

    expect(listener).toHaveBeenCalledTimes(2);
    expect(currentGeneration()).toBe(generationBefore);
    expect(scheduleDedupe.clear).not.toHaveBeenCalled();
    expect(panic).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("publishes one explicit project-load discontinuity at beat zero", () => {
    const clock = createManualClock(2);
    configurePositionBus(
      clock,
      120,
      { enabled: false, startBeat: 0, endBeat: 4 },
      true,
    );
    const events: PositionDiscontinuityEvent[] = [];
    const unsubscribe = subscribePositionDiscontinuity((event) => {
      events.push(event);
    });

    setPositionProjectLoaded(137);

    expect(events).toEqual([
      { reason: "project-load", ctxTime: 2, beat: 0 },
    ]);
    unsubscribe();
  });

  it("clears reservations and fades voices during teardown", () => {
    const generationBefore = currentGeneration();

    cleanupPlayback();

    expect(scheduleDedupe.clear).toHaveBeenCalledOnce();
    expect(panic).toHaveBeenCalledOnce();
    expect(currentGeneration()).toBe(generationBefore);
  });
});
