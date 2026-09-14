import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engine } from "@/audio/engine";
import {
  clearDecodedSampleCache,
  getDecodedSample,
  getDecodedSampleSync,
  primeDecodedSampleCache,
} from "@/storage/opfs";
import { createFakeAudioContext, type FakeAudioContext } from "../helpers/fakeAudioContext";

interface FakeOpfs {
  readonly getDirectory: ReturnType<typeof vi.fn>;
  readonly getDirectoryHandle: ReturnType<typeof vi.fn>;
  readonly getFileHandle: ReturnType<typeof vi.fn>;
  readonly getFile: ReturnType<typeof vi.fn>;
}

function installFakeOpfs(file: Blob): FakeOpfs {
  const getFile = vi.fn(async () => file);
  const getFileHandle = vi.fn(async () => ({ getFile }));
  const getDirectoryHandle = vi.fn(async () => ({ getFileHandle }));
  const getDirectory = vi.fn(async () => ({ getDirectoryHandle }));
  vi.stubGlobal("navigator", { storage: { getDirectory } });
  return { getDirectory, getDirectoryHandle, getFileHandle, getFile };
}

describe("decoded OPFS sample cache", () => {
  let context: FakeAudioContext;

  beforeEach(() => {
    clearDecodedSampleCache();
    context = createFakeAudioContext();
    engine.ctx = context.asAudioContext();
  });

  afterEach(() => {
    clearDecodedSampleCache();
    engine.ctx = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("supports a typed synchronous cache hit and a safe miss", () => {
    const buffer = context.createBuffer(1, 128, context.sampleRate);

    expect(getDecodedSampleSync("missing")).toBeNull();
    expect(getDecodedSampleSync("")).toBeNull();

    primeDecodedSampleCache("sample-a", buffer);
    expect(getDecodedSampleSync("sample-a")).toBe(buffer);

    clearDecodedSampleCache();
    expect(getDecodedSampleSync("sample-a")).toBeNull();
  });

  it("shares one OPFS read and decode across concurrent callers", async () => {
    const opfs = installFakeOpfs(new Blob([new Uint8Array(4_800)]));
    const decode = vi.spyOn(context, "decodeAudioData");

    const first = getDecodedSample("sample-a");
    const second = getDecodedSample("sample-a");

    expect(second).toBe(first);
    const [firstBuffer, secondBuffer] = await Promise.all([first, second]);

    expect(firstBuffer).toBe(secondBuffer);
    expect(opfs.getDirectory).toHaveBeenCalledOnce();
    expect(opfs.getDirectoryHandle).toHaveBeenCalledOnce();
    expect(opfs.getFileHandle).toHaveBeenCalledOnce();
    expect(opfs.getFile).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(getDecodedSampleSync("sample-a")).toBe(firstBuffer);
  });

  it("returns null when persistent storage is unavailable", async () => {
    vi.stubGlobal("navigator", { storage: {} });

    await expect(getDecodedSample("missing")).resolves.toBeNull();
    await expect(getDecodedSample("")).resolves.toBeNull();
    expect(getDecodedSampleSync("missing")).toBeNull();
  });
});
