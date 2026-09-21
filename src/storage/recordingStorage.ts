import { hasSample, putSample } from "./opfs";
import { t } from "@/i18n";

interface NavigatorStorageWithDirectory {
  getDirectory?: () => Promise<FileSystemDirectoryHandle>;
}

export interface RecordingStorageDependencies {
  readonly getDirectory: () => Promise<FileSystemDirectoryHandle>;
  readonly putSample: (file: Blob, originalName: string) => Promise<string>;
  readonly hasSample: (sampleId: string) => Promise<boolean>;
}

function browserDependencies(): RecordingStorageDependencies | null {
  if (typeof navigator === "undefined") return null;
  const storage = navigator.storage as unknown as NavigatorStorageWithDirectory;
  if (typeof storage.getDirectory !== "function") return null;
  return {
    getDirectory: () => storage.getDirectory!(),
    putSample,
    hasSample,
  };
}

export function recordingFileName(timestamp = Date.now()): string {
  const iso = new Date(timestamp).toISOString().replaceAll(":", "-");
  return t("recording.defaultFileName", { timestamp: iso });
}

/**
 * Persist a take through the same hash-addressed OPFS sample path as imports.
 * A post-write presence check prevents an in-memory-only sample from being
 * represented by a timeline clip when OPFS becomes unavailable mid-session.
 */
export async function storeRecordedWav(
  wav: Blob,
  originalName = recordingFileName(),
  dependencies: RecordingStorageDependencies | null = browserDependencies(),
): Promise<string> {
  if (!dependencies) {
    throw new Error(t("recording.opfsUnavailable"));
  }
  await dependencies.getDirectory();
  const sampleId = await dependencies.putSample(wav, originalName);
  if (!(await dependencies.hasSample(sampleId))) {
    throw new Error(t("recording.storageWriteFailed"));
  }
  return sampleId;
}
