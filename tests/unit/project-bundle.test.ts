import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeProjectBundle, encodeProjectBundle } from "@/storage/projectBundleCodec";
import { exportProjectBundle, importProjectBundle } from "@/storage/projectBundle";
import { makeProject } from "../helpers/makeProject";

const SAMPLE_ID = "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a";
const OTHER_ID = "0".repeat(64);
const SAMPLE_BYTES = new Uint8Array([1, 2, 3, 4]);

const opfsMocks = vi.hoisted(() => ({
  getSample: vi.fn<(id: string) => Promise<Blob | null>>(),
  getSampleMeta: vi.fn<(id: string) => { id: string; name: string; size: number; duration: number; type: string } | null>(),
  putSample: vi.fn<(blob: Blob, name: string) => Promise<string>>(),
  sha256: vi.fn<(blob: Blob) => Promise<string>>(),
}));

vi.mock("@/storage/opfs", () => opfsMocks);

async function hashBlob(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function audioProject(sampleId = SAMPLE_ID) {
  return makeProject({
    tracks: [{
      id: "audio-track",
      type: "audio",
      clips: [{ type: "audio", sampleId }],
    }],
  });
}

beforeEach(() => {
  vi.stubGlobal("Worker", undefined);
  opfsMocks.getSample.mockReset();
  opfsMocks.getSampleMeta.mockReset();
  opfsMocks.putSample.mockReset();
  opfsMocks.sha256.mockReset().mockImplementation(hashBlob);
  opfsMocks.getSampleMeta.mockReturnValue({
    id: SAMPLE_ID,
    name: "lesson.wav",
    size: SAMPLE_BYTES.byteLength,
    duration: 1,
    type: "audio/wav",
  });
  opfsMocks.putSample.mockResolvedValue(SAMPLE_ID);
});

describe("project bundle storage", () => {
  it("exports exact OPFS bytes and reports missing references", async () => {
    opfsMocks.getSample.mockImplementation(async (id) =>
      id === SAMPLE_ID ? new Blob([Uint8Array.from(SAMPLE_BYTES).buffer], { type: "audio/wav" }) : null,
    );
    const progress: string[] = [];

    const result = await exportProjectBundle(audioProject(), {
      onProgress: ({ phase }) => progress.push(phase),
    });
    const decoded = decodeProjectBundle(new Uint8Array(await result.blob.arrayBuffer()));

    expect(result.missingSampleIds).toEqual([]);
    expect(decoded.manifest.sampleIds).toEqual([SAMPLE_ID]);
    expect([...new Uint8Array(decoded.samples[0]!.data)]).toEqual([...SAMPLE_BYTES]);
    expect(progress).toContain("reading");
    expect(progress).toContain("compressing");

    const missing = await exportProjectBundle(audioProject(OTHER_ID));
    expect(missing.missingSampleIds).toEqual([OTHER_ID]);
    expect(decodeProjectBundle(new Uint8Array(await missing.blob.arrayBuffer())).missingSampleIds).toEqual([OTHER_ID]);
  });

  it("does not rewrite a sample whose existing OPFS blob matches its hash", async () => {
    const project = audioProject();
    const bundle = encodeProjectBundle(project, [{
      id: SAMPLE_ID,
      name: "lesson.wav",
      type: "audio/wav",
      data: SAMPLE_BYTES.slice().buffer,
    }]);
    opfsMocks.getSample.mockResolvedValue(
      new Blob([Uint8Array.from(SAMPLE_BYTES).buffer], { type: "audio/wav" }),
    );

    const result = await importProjectBundle(new Blob([Uint8Array.from(bundle).buffer]));

    expect(result.missingSampleIds).toEqual([]);
    expect(opfsMocks.putSample).not.toHaveBeenCalled();
  });

  it("verifies and restores a referenced bundled sample", async () => {
    const project = audioProject();
    const bundle = encodeProjectBundle(project, [{
      id: SAMPLE_ID,
      name: "lesson.wav",
      type: "audio/wav",
      data: SAMPLE_BYTES.slice().buffer,
    }]);
    opfsMocks.getSample.mockResolvedValue(null);
    const progress: string[] = [];

    const result = await importProjectBundle(new Blob([Uint8Array.from(bundle).buffer]), {
      onProgress: ({ phase }) => progress.push(phase),
    });

    expect(result.project.id).toBe(project.id);
    expect(result.missingSampleIds).toEqual([]);
    expect(opfsMocks.putSample).toHaveBeenCalledWith(expect.any(Blob), "lesson.wav");
    expect(progress).toEqual(expect.arrayContaining(["reading", "decompressing", "restoring"]));
  });

  it("reports a payload whose bytes do not match its declared SHA-256 id", async () => {
    const project = audioProject(OTHER_ID);
    const bundle = encodeProjectBundle(project, [{
      id: OTHER_ID,
      name: "tampered.wav",
      type: "audio/wav",
      data: SAMPLE_BYTES.slice().buffer,
    }]);
    opfsMocks.getSample.mockResolvedValue(null);

    const result = await importProjectBundle(new Blob([Uint8Array.from(bundle).buffer]));

    expect(result.missingSampleIds).toEqual([OTHER_ID]);
    expect(opfsMocks.putSample).not.toHaveBeenCalled();
  });

  it("honors an already-aborted signal before reading or writing", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(exportProjectBundle(audioProject(), { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(importProjectBundle(new Blob(), { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(opfsMocks.getSample).not.toHaveBeenCalled();
    expect(opfsMocks.putSample).not.toHaveBeenCalled();
  });
});
