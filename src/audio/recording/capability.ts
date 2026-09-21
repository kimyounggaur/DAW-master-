import type { AudioRecordingCapability } from "./types";
import { t } from "@/i18n";

interface RecordingCapabilityEnvironment {
  readonly secureContext: boolean;
  readonly hasGetUserMedia: boolean;
  readonly hasAudioWorkletNode: boolean;
  readonly hasAudioWorklet: boolean;
  readonly hasWorker: boolean;
  readonly hasOpfs: boolean;
}

function browserEnvironment(): RecordingCapabilityEnvironment {
  const audioContextConstructor =
    typeof window === "undefined"
      ? undefined
      : (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  const audioContextPrototype = audioContextConstructor?.prototype ?? null;
  const storage = typeof navigator === "undefined" ? null : (navigator.storage ?? null);
  return {
    secureContext: globalThis.isSecureContext === true,
    hasGetUserMedia:
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function",
    hasAudioWorkletNode: typeof AudioWorkletNode !== "undefined",
    hasAudioWorklet: audioContextPrototype !== null && "audioWorklet" in audioContextPrototype,
    hasWorker: typeof Worker !== "undefined",
    hasOpfs:
      storage !== null &&
      typeof (
        storage as StorageManager & {
          getDirectory?: () => Promise<FileSystemDirectoryHandle>;
        }
      ).getDirectory === "function",
  };
}

export function evaluateAudioRecordingCapability(
  environment: Readonly<RecordingCapabilityEnvironment>,
): AudioRecordingCapability {
  if (!environment.secureContext) {
    return {
      supported: false,
      code: "insecure-context",
      reason: t("recording.insecureContext"),
    };
  }
  if (!environment.hasGetUserMedia) {
    return {
      supported: false,
      code: "media-devices-unavailable",
      reason: t("recording.mediaDevicesUnavailable"),
    };
  }
  if (!environment.hasAudioWorkletNode || !environment.hasAudioWorklet) {
    return {
      supported: false,
      code: "audio-worklet-unavailable",
      reason: t("recording.audioWorkletUnavailable"),
    };
  }
  if (!environment.hasWorker) {
    return {
      supported: false,
      code: "wav-worker-unavailable",
      reason: t("recording.wavWorkerUnavailable"),
    };
  }
  if (!environment.hasOpfs) {
    return {
      supported: false,
      code: "opfs-unavailable",
      reason: t("recording.safeStorageUnavailable"),
    };
  }
  return { supported: true, code: "supported", reason: null };
}

export function getAudioRecordingCapability(): AudioRecordingCapability {
  return evaluateAudioRecordingCapability(browserEnvironment());
}
