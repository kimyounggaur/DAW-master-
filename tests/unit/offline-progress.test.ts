import { describe, expect, it } from "vitest";
import { renderOfflineContextWithCheckpoints } from "@/audio/render/offlineBounce";

class CheckpointOfflineContext {
  readonly suspendTimes: number[] = [];
  resumeCount = 0;
  private readonly pendingSuspends: Array<() => void> = [];
  private resolveRendering: ((buffer: AudioBuffer) => void) | null = null;

  suspend(time: number): Promise<void> {
    this.suspendTimes.push(time);
    return new Promise((resolve) => this.pendingSuspends.push(resolve));
  }

  resume(): Promise<void> {
    this.resumeCount += 1;
    queueMicrotask(() => this.advance());
    return Promise.resolve();
  }

  startRendering(): Promise<AudioBuffer> {
    queueMicrotask(() => this.advance());
    return new Promise((resolve) => {
      this.resolveRendering = resolve;
    });
  }

  private advance(): void {
    const next = this.pendingSuspends.shift();
    if (next) next();
    else this.resolveRendering?.({} as AudioBuffer);
  }

  asOfflineAudioContext(): OfflineAudioContext {
    return this as unknown as OfflineAudioContext;
  }
}

describe("offline render progress", () => {
  it("reports nineteen suspend checkpoints plus exact completion", async () => {
    const context = new CheckpointOfflineContext();
    const progress: number[] = [];
    await renderOfflineContextWithCheckpoints(
      context.asOfflineAudioContext(),
      20,
      { onProgress: (fraction) => progress.push(fraction) },
    );

    expect(context.suspendTimes).toHaveLength(19);
    expect(context.suspendTimes[0]).toBe(1);
    expect(context.suspendTimes.at(-1)).toBe(19);
    expect(progress).toEqual(
      Array.from({ length: 21 }, (_, index) => index / 20),
    );
  });

  it("rejects with AbortError and leaves the context suspended at a checkpoint", async () => {
    const context = new CheckpointOfflineContext();
    const controller = new AbortController();
    const rendering = renderOfflineContextWithCheckpoints(
      context.asOfflineAudioContext(),
      20,
      {
        signal: controller.signal,
        onProgress: (fraction) => {
          if (fraction === 0.25) controller.abort();
        },
      },
    );

    await expect(rendering).rejects.toMatchObject({ name: "AbortError" });
    expect(context.resumeCount).toBeLessThan(19);
  });
});
