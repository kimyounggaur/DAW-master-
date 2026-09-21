import type { CapturedAudio, RecorderWorkletMessage } from "./types";

interface ChannelChunk {
  readonly data: Float32Array;
  readonly frameCount: number;
}

/**
 * Main-thread owner for transferred recorder chunks. Messages from an old
 * worklet session are ignored, which prevents a late port delivery from being
 * appended to a newer take.
 */
export class Float32CaptureAssembler {
  private readonly channelChunks: ChannelChunk[][] = [];
  private acceptedFrames = 0;

  constructor(
    readonly sessionId: string,
    readonly sampleRate: number,
  ) {}

  accept(message: RecorderWorkletMessage): boolean {
    if (message.sessionId !== this.sessionId || message.type !== "chunk") return false;
    if (
      !Number.isInteger(message.frameCount) ||
      message.frameCount <= 0 ||
      message.channels.length === 0
    ) {
      return false;
    }
    if (
      message.channels.some(
        (channel) => !(channel instanceof Float32Array) || channel.length !== message.frameCount,
      )
    ) {
      return false;
    }

    while (this.channelChunks.length < message.channels.length) {
      this.channelChunks.push(
        this.acceptedFrames > 0
          ? [{ data: new Float32Array(this.acceptedFrames), frameCount: this.acceptedFrames }]
          : [],
      );
    }
    const silent = new Float32Array(message.frameCount);
    for (let channelIndex = 0; channelIndex < this.channelChunks.length; channelIndex += 1) {
      const channel = message.channels[channelIndex] ?? silent;
      this.channelChunks[channelIndex]?.push({
        data: channel,
        frameCount: message.frameCount,
      });
    }
    this.acceptedFrames += message.frameCount;
    return true;
  }

  get frameCount(): number {
    return this.acceptedFrames;
  }

  assemble(): CapturedAudio {
    const channels = this.channelChunks.map((chunks) => {
      const output = new Float32Array(this.acceptedFrames);
      let offset = 0;
      for (const chunk of chunks) {
        output.set(chunk.data.subarray(0, chunk.frameCount), offset);
        offset += chunk.frameCount;
      }
      return output;
    });
    return {
      channels,
      frameCount: this.acceptedFrames,
      sampleRate: this.sampleRate,
    };
  }
}
