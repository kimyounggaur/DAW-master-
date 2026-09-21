/// <reference lib="webworker" />

import type { RecorderWorkletCommand, RecorderWorkletMessage } from "../recording/types";

interface AudioWorkletPortLike extends EventTarget {
  onmessage: ((event: MessageEvent<RecorderWorkletCommand>) => void) | null;
  postMessage(message: RecorderWorkletMessage, transfer?: Transferable[]): void;
}

declare const AudioWorkletProcessor: {
  prototype: { readonly port: AudioWorkletPortLike };
  new (): { readonly port: AudioWorkletPortLike };
};
declare const currentFrame: number;
declare function registerProcessor(
  name: string,
  processorCtor: new () => {
    process(
      inputs: Float32Array[][],
      outputs: Float32Array[][],
      parameters: Record<string, Float32Array>,
    ): boolean;
  },
): void;

const CHUNK_FRAMES = 4_096;

function copyForMonitoring(input: readonly Float32Array[], output: readonly Float32Array[]): void {
  for (let channelIndex = 0; channelIndex < output.length; channelIndex += 1) {
    const destination = output[channelIndex];
    if (!destination) continue;
    const source = input[channelIndex] ?? input[0];
    if (source) destination.set(source.subarray(0, destination.length));
    else destination.fill(0);
  }
}

class Float32RecorderProcessor extends AudioWorkletProcessor {
  private sessionId: string | null = null;
  private startFrame = 0;
  private active = false;
  private totalFrames = 0;
  private bufferedFrames = 0;
  private buffers: Float32Array[] = [];

  constructor() {
    super();
    this.port.onmessage = (event) => this.onCommand(event.data);
  }

  private onCommand(command: RecorderWorkletCommand): void {
    if (command.type === "begin") {
      this.sessionId = command.sessionId;
      this.startFrame = Math.max(0, Math.round(command.startFrame));
      this.active = true;
      this.totalFrames = 0;
      this.bufferedFrames = 0;
      this.buffers = [];
      return;
    }
    if (command.sessionId !== this.sessionId) return;

    if (command.type === "cancel") {
      this.active = false;
      this.sessionId = null;
      this.bufferedFrames = 0;
      this.buffers = [];
      return;
    }

    if (command.type === "flush") {
      this.flushChunk();
      this.port.postMessage({
        type: "flush-complete",
        sessionId: command.sessionId,
        requestId: command.requestId,
        totalFrames: this.totalFrames,
      });
      return;
    }

    this.active = false;
    this.flushChunk();
    this.port.postMessage({
      type: "stop-complete",
      sessionId: command.sessionId,
      requestId: command.requestId,
      totalFrames: this.totalFrames,
    });
  }

  private ensureBuffers(channelCount: number): void {
    if (this.buffers.length === channelCount) return;
    if (this.bufferedFrames > 0) this.flushChunk();
    this.buffers = Array.from(
      { length: Math.max(1, channelCount) },
      () => new Float32Array(CHUNK_FRAMES),
    );
  }

  private append(input: readonly Float32Array[], offset: number, length: number): void {
    if (length <= 0) return;
    this.ensureBuffers(input.length);

    let sourceOffset = offset;
    let remaining = length;
    while (remaining > 0) {
      const writable = Math.min(remaining, CHUNK_FRAMES - this.bufferedFrames);
      for (let channelIndex = 0; channelIndex < this.buffers.length; channelIndex += 1) {
        const destination = this.buffers[channelIndex];
        const source = input[channelIndex] ?? input[0];
        if (!destination) continue;
        if (source) {
          destination.set(
            source.subarray(sourceOffset, sourceOffset + writable),
            this.bufferedFrames,
          );
        }
      }
      this.bufferedFrames += writable;
      this.totalFrames += writable;
      sourceOffset += writable;
      remaining -= writable;
      if (this.bufferedFrames === CHUNK_FRAMES) this.flushChunk();
    }
  }

  private flushChunk(): void {
    const sessionId = this.sessionId;
    if (!sessionId || this.bufferedFrames <= 0) return;
    const frameCount = this.bufferedFrames;
    const channels = this.buffers.map((buffer) => buffer.slice(0, frameCount));
    this.port.postMessage(
      { type: "chunk", sessionId, channels, frameCount },
      channels.map((channel) => channel.buffer),
    );
    this.bufferedFrames = 0;
    this.buffers = this.buffers.map(() => new Float32Array(CHUNK_FRAMES));
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0] ?? [];
    const output = outputs[0] ?? [];
    copyForMonitoring(input, output);

    const quantumFrames = input[0]?.length ?? output[0]?.length ?? 128;
    if (!this.active || quantumFrames <= 0) return true;

    const quantumEnd = currentFrame + quantumFrames;
    if (quantumEnd <= this.startFrame) return true;
    const offset = Math.max(0, this.startFrame - currentFrame);
    const captureInput = input.length > 0 ? input : [new Float32Array(quantumFrames)];
    this.append(captureInput, offset, quantumFrames - offset);
    return true;
  }
}

registerProcessor("flowdaw-float32-recorder", Float32RecorderProcessor);

export {};
