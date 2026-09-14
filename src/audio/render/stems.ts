import { zip } from "fflate";
import type { Project } from "@/model/project";
import type { Track } from "@/model/track";
import { bounceProject } from "./offlineBounce";
import { processAndEncodeWavInWorker, type WavBitDepth } from "./wavEncoder";
import type { NormalizeTargetDb, PeakAnalysis } from "./postProcess";
import { resolveBounceRange, type BounceRangeRequest } from "./renderPlan";

export type ExportPhase = "rendering" | "encoding" | "compressing";

export interface AudioExportProgress {
  fraction: number;
  phase: ExportPhase;
  trackIndex?: number;
  trackCount?: number;
  trackName?: string;
}

export interface AudioExportOptions {
  sampleRate: 44_100 | 48_000;
  numChannels: 1 | 2;
  range: BounceRangeRequest;
  tailSeconds: number | null;
  bitDepth: WavBitDepth;
  normalize: NormalizeTargetDb;
  dither: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: AudioExportProgress) => void;
}

export interface EncodedExportResult {
  blob: Blob;
  analysis: PeakAnalysis;
  appliedGain: number;
}

export interface StemExportResult {
  blob: Blob;
  stems: Array<{
    trackId: string;
    trackName: string;
    fileName: string;
    analysis: PeakAnalysis;
    appliedGain: number;
  }>;
}

interface BounceInvocationOptions {
  sampleRate: number;
  numChannels: 1 | 2;
  includeLauncher: boolean;
  includeMetronome: boolean;
  range: BounceRangeRequest;
  tailSeconds: number | null;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

export interface ExportDependencies {
  bounce: (project: Project, options: BounceInvocationOptions) => Promise<AudioBuffer>;
  encode: typeof processAndEncodeWavInWorker;
  archive: (
    files: Record<string, Uint8Array>,
    signal?: AbortSignal,
  ) => Promise<Uint8Array<ArrayBuffer>>;
}

const defaultDependencies: ExportDependencies = {
  // The renderer owns the broader option type. Keeping this adapter here lets
  // stem generation stay independent from its graph implementation.
  bounce: bounceProject as ExportDependencies["bounce"],
  encode: processAndEncodeWavInWorker,
  archive: zipWavFiles,
};

function abortError(): DOMException {
  return new DOMException("Export was cancelled.", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function clampProgress(fraction: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
}

function emitProgress(options: AudioExportOptions, progress: AudioExportProgress): void {
  options.onProgress?.({
    ...progress,
    fraction: clampProgress(progress.fraction),
  });
}

function makeBounceOptions(
  options: AudioExportOptions,
  range: BounceRangeRequest,
  onProgress: (fraction: number) => void,
): BounceInvocationOptions {
  const result: BounceInvocationOptions = {
    sampleRate: options.sampleRate,
    numChannels: options.numChannels,
    includeLauncher: false,
    includeMetronome: false,
    range,
    tailSeconds: options.tailSeconds,
    onProgress,
  };
  if (options.signal) result.signal = options.signal;
  return result;
}

function makeEncodeOptions(options: AudioExportOptions, onProgress: (fraction: number) => void) {
  const result = {
    bitDepth: options.bitDepth,
    dither: options.bitDepth === "32f" ? false : options.dither,
    normalize: options.normalize,
    onProgress,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  return result;
}

/** Render and encode the full mix without retaining a second main-thread copy. */
export async function renderMixdownWav(
  project: Project,
  options: AudioExportOptions,
  dependencies: ExportDependencies = defaultDependencies,
): Promise<EncodedExportResult> {
  throwIfAborted(options.signal);
  const buffer = await dependencies.bounce(
    project,
    makeBounceOptions(options, options.range, (fraction) => {
      emitProgress(options, {
        phase: "rendering",
        fraction: clampProgress(fraction) * 0.72,
      });
    }),
  );
  throwIfAborted(options.signal);
  const encoded = await dependencies.encode(
    buffer,
    makeEncodeOptions(options, (fraction) => {
      emitProgress(options, {
        phase: "encoding",
        fraction: 0.72 + clampProgress(fraction) * 0.28,
      });
    }),
  );
  emitProgress(options, { phase: "encoding", fraction: 1 });
  return encoded;
}

export function isExportableStemTrack(track: Readonly<Track>): boolean {
  return track.type !== "bus" && track.type !== "master" && track.name !== "Metronome";
}

export function exportableStemTracks(project: Readonly<Project>): Track[] {
  return project.tracks.filter(isExportableStemTrack);
}

/**
 * Retain one source track plus buses/master so its inserts, sends, bus returns,
 * and master processing remain identical to the full mix.
 */
export function createStemProject(project: Readonly<Project>, sourceTrackId: string): Project {
  const source = project.tracks.find((track) => track.id === sourceTrackId);
  if (!source || !isExportableStemTrack(source)) {
    throw new Error(`Track ${sourceTrackId} cannot be exported as a stem.`);
  }

  const retainedIds = new Set(
    project.tracks
      .filter(
        (track) => track.id === sourceTrackId || track.type === "bus" || track.type === "master",
      )
      .map((track) => track.id),
  );
  const clips = Object.fromEntries(
    Object.entries(project.clips).filter(([, clip]) => retainedIds.has(clip.trackId)),
  );
  const retainedClipIds = new Set(Object.keys(clips));
  const tracks = project.tracks
    .filter((track) => retainedIds.has(track.id))
    .map((track) => ({
      ...track,
      mixer: {
        ...track.mixer,
        soloed: false,
        sends: track.mixer.sends.filter((send) => retainedIds.has(send.targetTrackId)),
      },
      devices: track.devices.map((device) => ({
        ...device,
        params: { ...device.params },
      })),
      ...(track.instrument
        ? {
            instrument: {
              ...track.instrument,
              params: { ...track.instrument.params },
            },
          }
        : {}),
      timelineClips: track.timelineClips.filter((id) => retainedClipIds.has(id)),
      launcherSlots: track.launcherSlots.map((id) => (id && retainedClipIds.has(id) ? id : null)),
    }));

  return {
    ...project,
    meta: { ...project.meta },
    tracks,
    clips,
    scenes: project.scenes.map((scene) => ({ ...scene })),
    arrangement: { ...project.arrangement },
    markers: project.markers.map((marker) => ({ ...marker })),
  };
}

export function sanitizeExportFilename(value: string): string {
  const withoutKnownExtension = value.trim().replace(/\.(?:wav|zip)$/i, "");
  const withoutControlCharacters = Array.from(withoutKnownExtension, (character) =>
    character.charCodeAt(0) < 32 ? "_" : character,
  ).join("");
  const safe = withoutControlCharacters
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 100);
  return safe || "flowdaw-export";
}

function stemFileName(track: Readonly<Track>, index: number): string {
  const order = String(index + 1).padStart(2, "0");
  return `${order} - ${sanitizeExportFilename(track.name)}.wav`;
}

/** Create an asynchronous ZIP and terminate fflate immediately on cancellation. */
export function zipWavFiles(
  files: Record<string, Uint8Array>,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  if (signal?.aborted) return Promise.reject(abortError());

  return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
    let settled = false;
    let terminate: (() => void) | null = null;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = (): void => {
      terminate?.();
      finish(() => reject(abortError()));
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      terminate = zip(files, { level: 1 }, (error, data) => {
        if (error) finish(() => reject(error));
        else finish(() => resolve(data));
      });
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

/** Sequentially render source tracks to cap peak AudioBuffer memory usage. */
export async function renderStemZip(
  project: Project,
  options: AudioExportOptions,
  dependencies: ExportDependencies = defaultDependencies,
): Promise<StemExportResult> {
  const tracks = exportableStemTracks(project);
  if (tracks.length === 0) {
    throw new Error("There are no source tracks to export.");
  }

  const files: Record<string, Uint8Array> = {};
  const stems: StemExportResult["stems"] = [];
  const fixedRange = resolveBounceRange(project, options.range);
  const range: BounceRangeRequest = {
    mode: "loop",
    loop: fixedRange,
  };
  const renderShare = 0.68;
  const encodeShare = 0.32;
  const stemWorkShare = 0.94;

  for (let index = 0; index < tracks.length; index += 1) {
    throwIfAborted(options.signal);
    const track = tracks[index];
    if (!track) continue;
    const stemProject = createStemProject(project, track.id);
    const reportTrackProgress = (
      phase: Extract<ExportPhase, "rendering" | "encoding">,
      fraction: number,
    ): void => {
      const withinStem =
        phase === "rendering"
          ? clampProgress(fraction) * renderShare
          : renderShare + clampProgress(fraction) * encodeShare;
      emitProgress(options, {
        phase,
        fraction: ((index + withinStem) / tracks.length) * stemWorkShare,
        trackIndex: index + 1,
        trackCount: tracks.length,
        trackName: track.name,
      });
    };

    const buffer = await dependencies.bounce(
      stemProject,
      makeBounceOptions(options, range, (fraction) => reportTrackProgress("rendering", fraction)),
    );
    throwIfAborted(options.signal);
    const encoded = await dependencies.encode(
      buffer,
      makeEncodeOptions(options, (fraction) => reportTrackProgress("encoding", fraction)),
    );
    const fileName = stemFileName(track, index);
    files[fileName] = new Uint8Array(await encoded.blob.arrayBuffer());
    stems.push({
      trackId: track.id,
      trackName: track.name,
      fileName,
      analysis: encoded.analysis,
      appliedGain: encoded.appliedGain,
    });
  }

  throwIfAborted(options.signal);
  emitProgress(options, { phase: "compressing", fraction: stemWorkShare });
  const archive = await dependencies.archive(files, options.signal);
  throwIfAborted(options.signal);
  emitProgress(options, { phase: "compressing", fraction: 1 });
  return {
    blob: new Blob([archive.buffer], { type: "application/zip" }),
    stems,
  };
}
