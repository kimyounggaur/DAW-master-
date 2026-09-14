/// <reference lib="webworker" />

import {
  normalizeChannelsInPlace,
  type PeakAnalysis,
} from "../audio/render/postProcess";
import { encodeWavChannels } from "../audio/render/wavCodec";
import type {
  WavEncoderWorkerRequest,
  WavEncoderWorkerResponse,
} from "../audio/render/wavEncoder";

const scope: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

function send(message: WavEncoderWorkerResponse, transfer?: Transferable[]): void {
  if (transfer) scope.postMessage(message, transfer);
  else scope.postMessage(message);
}

scope.onmessage = (event: MessageEvent<WavEncoderWorkerRequest>) => {
  if (event.data.type !== "encode") return;
  try {
    const { channels, sampleRate, options } = event.data;
    let appliedGain = 1;
    let analysis: PeakAnalysis | undefined;

    if (options.analyzeTruePeak) {
      const processed = normalizeChannelsInPlace(
        channels,
        options.normalize ?? "off",
        (fraction) => {
          send({ type: "progress", fraction: fraction * 0.75 });
        },
      );
      appliedGain = processed.appliedGain;
      analysis = processed.analysis;
    }

    const buffer = encodeWavChannels(
      { channels, sampleRate },
      options,
      (fraction) => {
        send({
          type: "progress",
          fraction: options.analyzeTruePeak ? 0.75 + fraction * 0.25 : fraction,
        });
      },
    );
    const response: WavEncoderWorkerResponse = analysis
      ? { type: "complete", buffer, appliedGain, analysis }
      : { type: "complete", buffer, appliedGain };
    send(response, [buffer]);
  } catch (error) {
    send({
      type: "error",
      message: error instanceof Error ? error.message : "WAV encoding failed.",
    });
  }
};

export {};
