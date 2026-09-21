import { strFromU8, strToU8, unzipSync, zipSync, type UnzipFileInfo } from "fflate";
import { t } from "@/i18n";

export const FLOWDAW_FORMAT_VERSION = 1 as const;
export const FLOWDAW_MIME_TYPE = "application/x-flowdaw";
export const MAX_BUNDLE_BYTES = 1024 * 1024 * 1024;
export const MAX_BUNDLE_ENTRY_BYTES = 512 * 1024 * 1024;
export const MAX_BUNDLE_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_BUNDLE_ENTRIES = 4099;

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_PROJECT_BYTES = 32 * 1024 * 1024;
const MAX_SAMPLES = 4096;
const SHA256_ID = /^[a-f0-9]{64}$/;
const SAMPLE_PATH = /^samples\/[a-f0-9]{64}\.[a-z0-9]{1,8}$/;

export interface ProjectBundleSample {
  id: string;
  name: string;
  type: string;
  data: ArrayBuffer;
}

export interface ProjectBundleManifest {
  formatVersion: typeof FLOWDAW_FORMAT_VERSION;
  appVersion: string;
  createdAt: number;
  sampleIds: string[];
  samples: Array<{
    id: string;
    name: string;
    type: string;
    path: string;
  }>;
}

export interface DecodedProjectBundle {
  manifest: ProjectBundleManifest;
  project: unknown;
  samples: ProjectBundleSample[];
  missingSampleIds: string[];
}

export interface BundleCodecProgressOptions {
  onProgress?: (fraction: number) => void;
}

export interface EncodeProjectBundleOptions extends BundleCodecProgressOptions {
  sampleIds?: readonly string[];
}

export class ProjectBundleFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectBundleFormatError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function report(options: BundleCodecProgressOptions, fraction: number): void {
  options.onProgress?.(Math.max(0, Math.min(1, fraction)));
}

function formatError(message: string): ProjectBundleFormatError {
  return new ProjectBundleFormatError(message);
}

export function isSha256SampleId(value: string): boolean {
  return SHA256_ID.test(value);
}

function safeExtension(sample: Pick<ProjectBundleSample, "name" | "type">): string {
  const byMime: Record<string, string> = {
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/aiff": "aiff",
    "audio/x-aiff": "aiff",
  };
  const mimeExtension = byMime[sample.type.toLowerCase()];
  if (mimeExtension) return mimeExtension;
  const named = /\.([a-z0-9]{1,8})$/i.exec(sample.name)?.[1]?.toLowerCase();
  return named && ["wav", "mp3", "ogg", "flac", "m4a", "aac", "aif", "aiff"].includes(named)
    ? named
    : "bin";
}

function validateSampleMetadata(sample: ProjectBundleSample): void {
  if (!isSha256SampleId(sample.id)) {
    throw formatError(t("bundle.sampleIdInvalid", { id: sample.id }));
  }
  if (typeof sample.name !== "string" || sample.name.length === 0 || sample.name.length > 1024) {
    throw formatError(t("bundle.sampleFileNameInvalid", { id: sample.id }));
  }
  if (typeof sample.type !== "string" || sample.type.length === 0 || sample.type.length > 128) {
    throw formatError(t("bundle.sampleMimeInvalid", { id: sample.id }));
  }
  if (!(sample.data instanceof ArrayBuffer) || sample.data.byteLength > MAX_BUNDLE_ENTRY_BYTES) {
    throw formatError(t("bundle.sampleSizeInvalid", { id: sample.id }));
  }
}

function makeManifest(
  samples: readonly ProjectBundleSample[],
  declaredSampleIds: readonly string[],
  createdAt: number,
): ProjectBundleManifest {
  const unique = new Map<string, ProjectBundleSample>();
  for (const sample of samples) {
    validateSampleMetadata(sample);
    if (!unique.has(sample.id)) unique.set(sample.id, sample);
  }
  const sampleIds = [...new Set([...declaredSampleIds, ...unique.keys()])];
  if (sampleIds.length > MAX_SAMPLES) {
    throw formatError(t("bundle.sampleLimitExceeded", { count: MAX_SAMPLES.toLocaleString() }));
  }
  for (const id of sampleIds) {
    if (!isSha256SampleId(id)) throw formatError(t("bundle.sampleIdInvalid", { id }));
  }
  const descriptors = [...unique.values()].map((sample) => ({
    id: sample.id,
    name: sample.name,
    type: sample.type,
    path: `samples/${sample.id}.${safeExtension(sample)}`,
  }));
  return {
    formatVersion: FLOWDAW_FORMAT_VERSION,
    appVersion: "0.1.0",
    createdAt,
    sampleIds,
    samples: descriptors,
  };
}

export function encodeProjectBundle(
  project: unknown,
  samples: readonly ProjectBundleSample[],
  createdAt = Date.now(),
  options: EncodeProjectBundleOptions = {},
): Uint8Array {
  if (!Number.isFinite(createdAt) || createdAt < 0) {
    throw formatError(t("bundle.createdAtInvalid"));
  }
  report(options, 0);
  const manifest = makeManifest(samples, options.sampleIds ?? [], createdAt);
  const byId = new Map<string, ProjectBundleSample>();
  for (const sample of samples) {
    if (!byId.has(sample.id)) byId.set(sample.id, sample);
  }
  let manifestBytes: Uint8Array;
  let projectBytes: Uint8Array;
  try {
    manifestBytes = strToU8(JSON.stringify(manifest));
    projectBytes = strToU8(JSON.stringify(project));
  } catch (error) {
    throw formatError(
      t("bundle.projectSerializeFailed", {
        reason: error instanceof Error ? error.message : t("common.unknownError"),
      }),
    );
  }
  if (manifestBytes.byteLength > MAX_MANIFEST_BYTES) {
    throw formatError(t("bundle.manifestTooLarge"));
  }
  if (projectBytes.byteLength > MAX_PROJECT_BYTES) {
    throw formatError(t("bundle.projectJsonTooLarge"));
  }

  const files: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
  files["manifest.json"] = manifestBytes;
  files["project.json"] = projectBytes;
  let totalBytes = manifestBytes.byteLength + projectBytes.byteLength;
  manifest.samples.forEach((descriptor, index) => {
    const sample = byId.get(descriptor.id);
    if (!sample) return;
    totalBytes += sample.data.byteLength;
    if (totalBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
      throw formatError(t("bundle.unpackedTooLarge"));
    }
    files[descriptor.path] = new Uint8Array(sample.data);
    report(options, 0.05 + ((index + 1) / Math.max(1, manifest.samples.length)) * 0.25);
  });
  report(options, 0.35);
  let archive: Uint8Array;
  try {
    archive = zipSync(files, { level: 1 });
  } catch (error) {
    if (error instanceof ProjectBundleFormatError) throw error;
    throw formatError(
      t("bundle.compressFailed", {
        reason: error instanceof Error ? error.message : t("common.unknownError"),
      }),
    );
  }
  if (archive.byteLength > MAX_BUNDLE_BYTES) throw formatError(t("bundle.tooLarge"));
  report(options, 1);
  return archive;
}

interface ArchiveScan {
  coreFiles: Record<string, Uint8Array>;
  entries: Map<string, UnzipFileInfo>;
  samplePaths: Set<string>;
}

function assertSafeArchivePath(path: string): void {
  const hasControlCharacter = [...path].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
  if (
    path.length === 0 ||
    path.length > 256 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    hasControlCharacter ||
    path.split("/").some((part) => part === "." || part === "..")
  ) {
    throw formatError(t("bundle.unsafeZipPath", { path }));
  }
}

function scanArchive(data: Uint8Array, options: BundleCodecProgressOptions): ArchiveScan {
  if (data.byteLength === 0) throw formatError(t("bundle.emptyFile"));
  if (data.byteLength > MAX_BUNDLE_BYTES) throw formatError(t("bundle.tooLarge"));
  const entries = new Map<string, UnzipFileInfo>();
  const samplePaths = new Set<string>();
  let totalBytes = 0;
  report(options, 0.02);
  let coreFiles: Record<string, Uint8Array>;
  try {
    coreFiles = unzipSync(data, {
      filter: (entry) => {
        assertSafeArchivePath(entry.name);
        if (entries.has(entry.name)) {
          throw formatError(t("bundle.duplicateZipEntry", { name: entry.name }));
        }
        if (entries.size >= MAX_BUNDLE_ENTRIES) {
          throw formatError(t("bundle.zipEntryLimitExceeded"));
        }
        if (entry.compression !== 0 && entry.compression !== 8) {
          throw formatError(t("bundle.zipCompressionUnsupported", { name: entry.name }));
        }
        if (entry.originalSize > MAX_BUNDLE_ENTRY_BYTES) {
          throw formatError(t("bundle.zipEntryTooLarge", { name: entry.name }));
        }
        totalBytes += entry.originalSize;
        if (totalBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
          throw formatError(t("bundle.zipUnpackedTooLarge"));
        }
        const isCore = entry.name === "manifest.json" || entry.name === "project.json";
        const isSample = SAMPLE_PATH.test(entry.name);
        const isSampleDirectory = entry.name === "samples/" && entry.originalSize === 0;
        if (!isCore && !isSample && !isSampleDirectory) {
          throw formatError(t("bundle.zipEntryForbidden", { name: entry.name }));
        }
        if (entry.name === "manifest.json" && entry.originalSize > MAX_MANIFEST_BYTES) {
          throw formatError(t("bundle.manifestTooLarge"));
        }
        if (entry.name === "project.json" && entry.originalSize > MAX_PROJECT_BYTES) {
          throw formatError(t("bundle.projectJsonTooLarge"));
        }
        entries.set(entry.name, { ...entry });
        if (isSample) samplePaths.add(entry.name);
        return isCore;
      },
    });
  } catch (error) {
    if (error instanceof ProjectBundleFormatError) throw error;
    throw formatError(
      t("bundle.zipReadFailed", {
        reason: error instanceof Error ? error.message : t("common.unknownError"),
      }),
    );
  }
  report(options, 0.3);
  return { coreFiles, entries, samplePaths };
}

function parseJson(bytes: Uint8Array, name: string): unknown {
  try {
    return JSON.parse(strFromU8(bytes)) as unknown;
  } catch (error) {
    throw formatError(
      t("bundle.jsonInvalid", {
        name,
        reason: error instanceof Error ? error.message : t("common.unknownError"),
      }),
    );
  }
}

function parseManifest(value: unknown): ProjectBundleManifest {
  if (!isRecord(value) || value.formatVersion !== FLOWDAW_FORMAT_VERSION) {
    throw formatError(t("bundle.formatUnsupported"));
  }
  if (!Array.isArray(value.samples) || !Array.isArray(value.sampleIds)) {
    throw formatError(t("bundle.manifestSamplesInvalid"));
  }
  if (value.samples.length > MAX_SAMPLES || value.sampleIds.length > MAX_SAMPLES) {
    throw formatError(t("bundle.manifestSampleLimitExceeded"));
  }
  const sampleIds: string[] = [];
  const seenIds = new Set<string>();
  for (const candidate of value.sampleIds) {
    if (typeof candidate !== "string" || !isSha256SampleId(candidate)) {
      throw formatError(t("bundle.manifestSampleIdInvalid"));
    }
    if (seenIds.has(candidate)) {
      throw formatError(t("bundle.manifestSampleIdDuplicate", { id: candidate }));
    }
    seenIds.add(candidate);
    sampleIds.push(candidate);
  }

  const samples: ProjectBundleManifest["samples"] = [];
  const descriptorIds = new Set<string>();
  const descriptorPaths = new Set<string>();
  for (const candidate of value.samples) {
    if (
      !isRecord(candidate) ||
      typeof candidate.id !== "string" ||
      !isSha256SampleId(candidate.id) ||
      typeof candidate.name !== "string" ||
      candidate.name.length === 0 ||
      candidate.name.length > 1024 ||
      typeof candidate.type !== "string" ||
      candidate.type.length === 0 ||
      candidate.type.length > 128 ||
      typeof candidate.path !== "string" ||
      !SAMPLE_PATH.test(candidate.path)
    ) {
      throw formatError(t("bundle.manifestDescriptorInvalid"));
    }
    assertSafeArchivePath(candidate.path);
    const expectedPrefix = `samples/${candidate.id}.`;
    if (!candidate.path.startsWith(expectedPrefix)) {
      throw formatError(t("bundle.samplePathHashMismatch", { path: candidate.path }));
    }
    if (!seenIds.has(candidate.id)) {
      throw formatError(t("bundle.sampleNotDeclared", { id: candidate.id }));
    }
    if (descriptorIds.has(candidate.id) || descriptorPaths.has(candidate.path)) {
      throw formatError(t("bundle.sampleDescriptorDuplicate", { id: candidate.id }));
    }
    descriptorIds.add(candidate.id);
    descriptorPaths.add(candidate.path);
    samples.push({
      id: candidate.id,
      name: candidate.name,
      type: candidate.type,
      path: candidate.path,
    });
  }
  if (
    typeof value.appVersion !== "string" ||
    value.appVersion.length === 0 ||
    value.appVersion.length > 64 ||
    typeof value.createdAt !== "number" ||
    !Number.isFinite(value.createdAt) ||
    value.createdAt < 0
  ) {
    throw formatError(t("bundle.manifestMetadataInvalid"));
  }
  return {
    formatVersion: FLOWDAW_FORMAT_VERSION,
    appVersion: value.appVersion,
    createdAt: value.createdAt,
    sampleIds,
    samples,
  };
}

export function decodeProjectBundle(
  data: Uint8Array,
  options: BundleCodecProgressOptions = {},
): DecodedProjectBundle {
  const { coreFiles, entries, samplePaths } = scanArchive(data, options);
  const manifestBytes = coreFiles["manifest.json"];
  const projectBytes = coreFiles["project.json"];
  if (!manifestBytes || !projectBytes) {
    throw formatError(t("bundle.requiredFilesMissing"));
  }
  const manifest = parseManifest(parseJson(manifestBytes, "manifest.json"));
  const project = parseJson(projectBytes, "project.json");
  const descriptorPaths = new Set(manifest.samples.map((sample) => sample.path));
  for (const path of samplePaths) {
    if (!descriptorPaths.has(path)) {
      throw formatError(t("bundle.undeclaredSampleFile", { path }));
    }
  }
  report(options, 0.4);

  let sampleFiles: Record<string, Uint8Array> = {};
  if (descriptorPaths.size > 0) {
    let visited = 0;
    try {
      sampleFiles = unzipSync(data, {
        filter: (entry) => {
          if (!descriptorPaths.has(entry.name)) return false;
          visited += 1;
          report(options, 0.4 + (visited / descriptorPaths.size) * 0.5);
          return true;
        },
      });
    } catch (error) {
      if (error instanceof ProjectBundleFormatError) throw error;
      throw formatError(
        t("bundle.sampleUnpackFailed", {
          reason: error instanceof Error ? error.message : t("common.unknownError"),
        }),
      );
    }
  }
  const samples: ProjectBundleSample[] = [];
  const restoredSampleIds = new Set<string>();
  for (const descriptor of manifest.samples) {
    const bytes = sampleFiles[descriptor.path];
    const entry = entries.get(descriptor.path);
    if (!bytes || !entry) {
      continue;
    }
    const owned = Uint8Array.from(bytes);
    samples.push({
      id: descriptor.id,
      name: descriptor.name,
      type: descriptor.type,
      data: owned.buffer,
    });
    restoredSampleIds.add(descriptor.id);
  }
  const missingSampleIds = manifest.sampleIds.filter((id) => !restoredSampleIds.has(id));
  report(options, 1);
  return { manifest, project, samples, missingSampleIds };
}
