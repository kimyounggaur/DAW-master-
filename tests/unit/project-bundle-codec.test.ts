import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  decodeProjectBundle,
  encodeProjectBundle,
  ProjectBundleFormatError,
} from "@/storage/projectBundleCodec";
import { makeProject } from "../helpers/makeProject";

const SAMPLE_ID = "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a";

function archiveWith(manifest: unknown, extra: Record<string, Uint8Array> = {}): Uint8Array {
  return zipSync({
    "manifest.json": strToU8(JSON.stringify(manifest)),
    "project.json": strToU8(JSON.stringify(makeProject())),
    ...extra,
  });
}

describe(".flowdaw bundle codec", () => {
  it("round-trips project JSON and deduplicated original sample bytes", () => {
    const project = makeProject({ id: "portable" });
    const sample = {
      id: SAMPLE_ID,
      name: "lesson.wav",
      type: "audio/wav",
      data: new Uint8Array([1, 2, 3, 4]).buffer,
    };
    const archive = encodeProjectBundle(project, [sample, sample], 123);
    const decoded = decodeProjectBundle(archive);

    expect(decoded.project).toEqual(project);
    expect(decoded.manifest.createdAt).toBe(123);
    expect(decoded.manifest.sampleIds).toEqual([SAMPLE_ID]);
    expect(decoded.manifest.samples[0]?.path).toBe(`samples/${SAMPLE_ID}.wav`);
    expect(decoded.samples).toHaveLength(1);
    expect(decoded.missingSampleIds).toEqual([]);
    expect([...new Uint8Array(decoded.samples[0]!.data)]).toEqual([1, 2, 3, 4]);
  });

  it("rejects archives without the required entries", () => {
    expect(() => decodeProjectBundle(new Uint8Array())).toThrow(ProjectBundleFormatError);
    expect(() => decodeProjectBundle(zipSync({ "project.json": strToU8("{}") }))).toThrow(
      /manifest\.json/,
    );
  });

  it("retains declared missing samples so import can report them", () => {
    const archive = encodeProjectBundle(makeProject(), [], 123, { sampleIds: [SAMPLE_ID] });
    const decoded = decodeProjectBundle(archive);

    expect(decoded.samples).toEqual([]);
    expect(decoded.missingSampleIds).toEqual([SAMPLE_ID]);
  });

  it("rejects traversal paths, orphan payloads, and malformed hashes", () => {
    const baseManifest = {
      formatVersion: 1,
      appVersion: "0.1.0",
      createdAt: 123,
      sampleIds: [SAMPLE_ID],
      samples: [],
    };
    expect(() => decodeProjectBundle(archiveWith(baseManifest, {
      "samples/../escape.wav": new Uint8Array([1]),
    }))).toThrow(/ZIP 경로|허용되지 않은 ZIP/);
    expect(() => decodeProjectBundle(archiveWith(baseManifest, {
      [`samples/${SAMPLE_ID}.wav`]: new Uint8Array([1]),
    }))).toThrow(/manifest에 없는 샘플/);
    expect(() => decodeProjectBundle(archiveWith({
      ...baseManifest,
      sampleIds: ["not-a-hash"],
    }))).toThrow(/SHA-256/);
  });

  it("rejects descriptor paths whose hash does not match the descriptor", () => {
    const otherId = "0".repeat(64);
    expect(() => decodeProjectBundle(archiveWith({
      formatVersion: 1,
      appVersion: "0.1.0",
      createdAt: 123,
      sampleIds: [SAMPLE_ID],
      samples: [{
        id: SAMPLE_ID,
        name: "lesson.wav",
        type: "audio/wav",
        path: `samples/${otherId}.wav`,
      }],
    }))).toThrow(/경로와 해시 ID/);
  });
});
