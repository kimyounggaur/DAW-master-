import { describe, expect, it } from "vitest";
import {
  bumpGeneration,
  currentGeneration,
  currentGenerationReason,
  currentPlaybackSession,
  isPlaybackGenerationActive,
} from "@/audio/playbackSession";

describe("playback generation", () => {
  it("increments the namespace and records why it changed", () => {
    const before = currentGeneration();

    const generation = bumpGeneration("seek");

    expect(generation).toBe(before + 1);
    expect(currentGeneration()).toBe(generation);
    expect(currentGenerationReason()).toBe("seek");
    expect(currentPlaybackSession()).toEqual({ generation, reason: "seek" });
  });

  it("uses an explicit manual reason for legacy no-argument callers", () => {
    const generation = bumpGeneration();

    expect(currentPlaybackSession()).toEqual({ generation, reason: "manual" });
  });

  it("keeps natural-loop namespaces active until the next command", () => {
    const commandGeneration = bumpGeneration("seek");
    const loopGeneration = bumpGeneration("loop-wrap");

    expect(isPlaybackGenerationActive(commandGeneration)).toBe(true);
    expect(isPlaybackGenerationActive(loopGeneration)).toBe(true);

    const nextCommandGeneration = bumpGeneration("stop");
    expect(isPlaybackGenerationActive(commandGeneration)).toBe(false);
    expect(isPlaybackGenerationActive(loopGeneration)).toBe(false);
    expect(isPlaybackGenerationActive(nextCommandGeneration)).toBe(true);
  });
});
