import { describe, expect, it } from "vitest";
import { evaluateAudioRecordingCapability } from "@/audio/recording/capability";

const supported = {
  secureContext: true,
  hasGetUserMedia: true,
  hasAudioWorkletNode: true,
  hasAudioWorklet: true,
  hasWorker: true,
  hasOpfs: true,
};

describe("audio recording capability", () => {
  it("requires every lossless recording primitive", () => {
    expect(evaluateAudioRecordingCapability(supported)).toEqual({
      supported: true,
      code: "supported",
      reason: null,
    });
  });

  it.each([
    ["secureContext", "insecure-context"],
    ["hasGetUserMedia", "media-devices-unavailable"],
    ["hasAudioWorkletNode", "audio-worklet-unavailable"],
    ["hasAudioWorklet", "audio-worklet-unavailable"],
    ["hasWorker", "wav-worker-unavailable"],
    ["hasOpfs", "opfs-unavailable"],
  ] as const)("reports an explicit reason when %s is unavailable", (key, code) => {
    expect(evaluateAudioRecordingCapability({ ...supported, [key]: false })).toMatchObject({
      supported: false,
      code,
    });
    expect(evaluateAudioRecordingCapability({ ...supported, [key]: false }).reason).not.toBe("");
  });
});
