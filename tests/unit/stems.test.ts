import { unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import {
  createStemProject,
  exportableStemTracks,
  renderMixdownWav,
  renderStemZip,
  sanitizeExportFilename,
  zipWavFiles,
  type AudioExportOptions,
  type ExportDependencies,
} from "@/audio/render/stems";
import type { PeakAnalysis } from "@/audio/render/postProcess";
import type { Project } from "@/model/project";
import { makeProject } from "../helpers/makeProject";

const cleanAnalysis: PeakAnalysis = {
  samplePeak: 0.5,
  samplePeakDb: -6.0206,
  truePeak: 0.6,
  truePeakDb: -4.4369,
  truePeakClips: false,
};

function makeOptions(onProgress?: AudioExportOptions["onProgress"]): AudioExportOptions {
  const options: AudioExportOptions = {
    sampleRate: 48_000,
    numChannels: 2,
    range: { mode: "whole" },
    tailSeconds: null,
    bitDepth: 24,
    normalize: -1,
    dither: true,
  };
  if (onProgress) options.onProgress = onProgress;
  return options;
}

function makeStemProjectFixture() {
  return makeProject({
    title: "Stem Fixture",
    tracks: [
      {
        id: "voice",
        type: "audio",
        name: "Lead / Vocal",
        mixer: {
          soloed: true,
          sends: [{ targetTrackId: "fx", amountDb: -6, preFader: false }],
        },
        clips: [
          {
            id: "voice-clip",
            type: "audio",
            startBeat: 2,
            lengthBeats: 4,
          },
        ],
      },
      {
        id: "keys",
        type: "instrument",
        name: "Keys",
        clips: [
          {
            id: "keys-clip",
            type: "midi",
            startBeat: 8,
            lengthBeats: 2,
          },
        ],
      },
      {
        id: "fx",
        type: "bus",
        name: "Hall",
        mixer: {
          sends: [{ targetTrackId: "master", amountDb: 0, preFader: false }],
        },
      },
      { id: "metro", type: "instrument", name: "Metronome" },
    ],
  });
}

describe("stem project rendering", () => {
  it("isolates one source while retaining its bus and master route", () => {
    const project = makeStemProjectFixture();
    const stem = createStemProject(project, "voice");

    expect(stem.tracks.map((track) => track.id)).toEqual(["voice", "fx", "master"]);
    expect(Object.keys(stem.clips)).toEqual(["voice-clip"]);
    expect(stem.tracks[0]?.timelineClips).toEqual(["voice-clip"]);
    expect(stem.tracks[0]?.mixer.sends).toEqual([
      { targetTrackId: "fx", amountDb: -6, preFader: false },
    ]);
    expect(stem.tracks.every((track) => !track.mixer.soloed)).toBe(true);
    expect(project.tracks[0]?.mixer.soloed).toBe(true);
  });

  it("lists only source tracks and produces safe file names", () => {
    const project = makeStemProjectFixture();
    expect(exportableStemTracks(project).map((track) => track.id)).toEqual(["voice", "keys"]);
    expect(sanitizeExportFilename(" Session: 01/Take?.wav ")).toBe("Session_ 01_Take_");
    expect(sanitizeExportFilename("... ")).toBe("flowdaw-export");
  });

  it("renders source tracks sequentially and fixes one common selection range", async () => {
    const project = makeStemProjectFixture();
    const calls: string[] = [];
    const progress: number[] = [];
    const fakeBuffer = {} as AudioBuffer;
    const dependencies: ExportDependencies = {
      bounce: vi.fn(
        async (stemProject: Project, options: Parameters<ExportDependencies["bounce"]>[1]) => {
          const source = stemProject.tracks.find(
            (track) => track.type !== "bus" && track.type !== "master",
          );
          calls.push(`bounce:${source?.id ?? "none"}`);
          options.onProgress?.(0.5);
          options.onProgress?.(1);
          expect(options.range).toEqual({
            mode: "loop",
            loop: { startBeat: 2, endBeat: 6 },
          });
          return fakeBuffer;
        },
      ),
      encode: vi.fn(async (_buffer, options) => {
        calls.push("encode");
        options.onProgress?.(1);
        return {
          blob: new Blob([Uint8Array.of(1, 2, 3)]),
          analysis: cleanAnalysis,
          appliedGain: 0.8,
        };
      }),
      archive: vi.fn(async (files) => {
        calls.push(`archive:${Object.keys(files).length}`);
        return Uint8Array.of(80, 75);
      }),
    };
    const options = makeOptions((state) => progress.push(state.fraction));
    options.range = {
      mode: "selection",
      selectedClipIds: ["voice-clip"],
    };

    const result = await renderStemZip(project, options, dependencies);

    expect(calls).toEqual(["bounce:voice", "encode", "bounce:keys", "encode", "archive:2"]);
    expect(result.stems.map((stem) => stem.fileName)).toEqual([
      "01 - Lead _ Vocal.wav",
      "02 - Keys.wav",
    ]);
    expect(result.blob.type).toBe("application/zip");
    expect(progress.at(-1)).toBe(1);
    expect(
      progress.every((value, index) => index === 0 || value >= (progress[index - 1] ?? 0)),
    ).toBe(true);
  });

  it("maps mixdown render and encode progress without regressing", async () => {
    const progress: number[] = [];
    const dependencies: ExportDependencies = {
      bounce: vi.fn(async (_project, options) => {
        options.onProgress?.(0.5);
        options.onProgress?.(1);
        return {} as AudioBuffer;
      }),
      encode: vi.fn(async (_buffer, options) => {
        options.onProgress?.(0.5);
        options.onProgress?.(1);
        return {
          blob: new Blob(["wav"]),
          analysis: cleanAnalysis,
          appliedGain: 1,
        };
      }),
      archive: vi.fn(),
    };

    const result = await renderMixdownWav(
      makeStemProjectFixture(),
      makeOptions((state) => progress.push(state.fraction)),
      dependencies,
    );

    expect(result.analysis).toEqual(cleanAnalysis);
    expect(progress).toEqual([0.36, 0.72, 0.86, 1, 1]);
  });
});

describe("stem ZIP creation", () => {
  it("archives every WAV entry asynchronously", async () => {
    const archive = await zipWavFiles({
      "01.wav": Uint8Array.of(1, 2),
      "02.wav": Uint8Array.of(3, 4, 5),
    });
    const files = unzipSync(archive);
    expect([...(files["01.wav"] ?? [])]).toEqual([1, 2]);
    expect([...(files["02.wav"] ?? [])]).toEqual([3, 4, 5]);
  });

  it("rejects before allocating compression work when cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      zipWavFiles({ "stem.wav": Uint8Array.of(1) }, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});
