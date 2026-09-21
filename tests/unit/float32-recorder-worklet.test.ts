import { afterEach, describe, expect, it, vi } from "vitest";
import type { RecorderWorkletCommand, RecorderWorkletMessage } from "@/audio/recording/types";

interface ProcessorInstance {
  readonly port: PortStub;
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

class PortStub extends EventTarget {
  onmessage: ((event: MessageEvent<RecorderWorkletCommand>) => void) | null = null;
  readonly sent: RecorderWorkletMessage[] = [];

  postMessage(message: RecorderWorkletMessage): void {
    this.sent.push(message);
  }

  command(command: RecorderWorkletCommand): void {
    this.onmessage?.({ data: command } as MessageEvent<RecorderWorkletCommand>);
  }
}

class ProcessorBaseStub {
  readonly port = new PortStub();
}

describe("Float32 recorder AudioWorklet protocol", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("starts on an exact frame, copies monitoring audio, flushes partial data, and rejects stale commands", async () => {
    let registeredConstructor: unknown = null;
    const registerProcessor = vi.fn((name: string, value: new () => ProcessorInstance) => {
      expect(name).toBe("flowdaw-float32-recorder");
      registeredConstructor = value;
    });
    vi.stubGlobal("AudioWorkletProcessor", ProcessorBaseStub);
    vi.stubGlobal("registerProcessor", registerProcessor);
    vi.stubGlobal("currentFrame", 100);
    await import("@/audio/worklets/float32Recorder.worklet");
    if (typeof registeredConstructor !== "function") {
      throw new Error("processor was not registered");
    }

    const Processor = registeredConstructor as new () => ProcessorInstance;
    const processor = new Processor();
    processor.port.command({
      type: "begin",
      sessionId: "take-a",
      startFrame: 102,
    });
    const output = new Float32Array(4);
    expect(processor.process([[new Float32Array([0.1, 0.2, 0.3, 0.4])]], [[output]], {})).toBe(
      true,
    );
    expect([...output]).toEqual([...new Float32Array([0.1, 0.2, 0.3, 0.4])]);

    processor.port.command({
      type: "flush",
      sessionId: "stale",
      requestId: 1,
    });
    expect(processor.port.sent).toHaveLength(0);
    processor.port.command({
      type: "flush",
      sessionId: "take-a",
      requestId: 2,
    });
    expect(processor.port.sent).toHaveLength(2);
    const chunk = processor.port.sent[0];
    expect(chunk).toMatchObject({ type: "chunk", sessionId: "take-a", frameCount: 2 });
    if (chunk?.type !== "chunk") throw new Error("partial chunk was not emitted");
    expect([...chunk.channels[0]!]).toEqual([...new Float32Array([0.3, 0.4])]);
    expect(processor.port.sent[1]).toEqual({
      type: "flush-complete",
      sessionId: "take-a",
      requestId: 2,
      totalFrames: 2,
    });

    vi.stubGlobal("currentFrame", 104);
    processor.process([[new Float32Array([0.5, 0.6])]], [[new Float32Array(2)]], {});
    processor.port.command({ type: "stop", sessionId: "take-a", requestId: 3 });
    expect(processor.port.sent.at(-1)).toEqual({
      type: "stop-complete",
      sessionId: "take-a",
      requestId: 3,
      totalFrames: 4,
    });

    processor.port.command({ type: "stop", sessionId: "take-a", requestId: 4 });
    expect(processor.port.sent.at(-1)).toEqual({
      type: "stop-complete",
      sessionId: "take-a",
      requestId: 4,
      totalFrames: 4,
    });
  });
});
