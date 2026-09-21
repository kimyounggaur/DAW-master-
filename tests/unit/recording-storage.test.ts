import { describe, expect, it, vi } from "vitest";
import {
  recordingFileName,
  storeRecordedWav,
  type RecordingStorageDependencies,
} from "@/storage/recordingStorage";

function dependencies(hasPersistedSample = true): RecordingStorageDependencies {
  return {
    getDirectory: vi.fn(async () => ({}) as FileSystemDirectoryHandle),
    putSample: vi.fn(async () => "sample-hash"),
    hasSample: vi.fn(async () => hasPersistedSample),
  };
}

describe("recording OPFS storage", () => {
  it("uses the shared sample path and verifies the hash-addressed file", async () => {
    const deps = dependencies();
    const wav = new Blob([new Uint8Array([1, 2])], { type: "audio/wav" });
    await expect(storeRecordedWav(wav, "take.wav", deps)).resolves.toBe("sample-hash");
    expect(deps.getDirectory).toHaveBeenCalledOnce();
    expect(deps.putSample).toHaveBeenCalledWith(wav, "take.wav");
    expect(deps.hasSample).toHaveBeenCalledWith("sample-hash");
  });

  it("never creates a misleading in-memory-only recording", async () => {
    const wav = new Blob([], { type: "audio/wav" });
    await expect(storeRecordedWav(wav, "take.wav", null)).rejects.toThrow("OPFS");
    await expect(storeRecordedWav(wav, "take.wav", dependencies(false))).rejects.toThrow(
      "기록되지 않았습니다",
    );
  });

  it("builds a portable WAV filename", () => {
    expect(recordingFileName(Date.UTC(2026, 8, 14, 3, 4, 5))).toBe(
      "FlowDAW-recording-2026-09-14T03-04-05.000Z.wav",
    );
  });
});
