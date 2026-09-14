/// <reference lib="webworker" />

import {
  generateReverbIrData,
  type ReverbIrWorkerRequest,
  type ReverbIrWorkerResponse,
} from "../audio/devices/reverbIr";

const workerScope = self as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<ReverbIrWorkerRequest>): void => {
  const { id, spec } = event.data;
  const data = generateReverbIrData(spec);
  const left = data.channels[0].buffer as ArrayBuffer;
  const right = data.channels[1].buffer as ArrayBuffer;
  const response: ReverbIrWorkerResponse = {
    id,
    key: data.key,
    sampleRate: data.sampleRate,
    channelBuffers: [left, right],
  };
  workerScope.postMessage(response, [left, right]);
};

export {};
