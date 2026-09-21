import type { Project } from "@/model/project";
import { t } from "@/i18n";
import { migrateWithReport, type MigrationResult } from "@/model/migrations";
import { getSample, getSampleMeta, putSample, sha256 } from "./opfs";
import {
  decodeProjectBundle,
  encodeProjectBundle,
  FLOWDAW_MIME_TYPE,
  isSha256SampleId,
  MAX_BUNDLE_BYTES,
  type DecodedProjectBundle,
  type ProjectBundleSample,
} from "./projectBundleCodec";

export interface ProjectBundleProgress {
  phase: "reading" | "compressing" | "decompressing" | "restoring";
  fraction: number;
}

export interface ProjectBundleOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ProjectBundleProgress) => void;
}

export interface ProjectBundleExportResult {
  blob: Blob;
  missingSampleIds: string[];
}

export interface ProjectBundleImportResult extends MigrationResult {
  missingSampleIds: string[];
}

type WorkerRequest =
  | { type: "encode"; project: Project; samples: ProjectBundleSample[]; sampleIds: string[]; createdAt: number }
  | { type: "decode"; data: ArrayBuffer };

type WorkerResponse =
  | { type: "progress"; fraction: number }
  | { type: "encoded"; data: ArrayBuffer }
  | { type: "decoded"; bundle: DecodedProjectBundle }
  | { type: "error"; message: string };

function abortError(): DOMException {
  return new DOMException("Project bundle operation was cancelled.", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function emitProgress(
  options: ProjectBundleOptions,
  phase: ProjectBundleProgress["phase"],
  fraction: number,
): void {
  options.onProgress?.({ phase, fraction: Math.max(0, Math.min(1, fraction)) });
}

function runBundleWorker<T extends WorkerResponse>(
  request: WorkerRequest,
  transfer: Transferable[],
  expectedType: T["type"],
  options: ProjectBundleOptions,
): Promise<T> {
  if (options.signal?.aborted) return Promise.reject(abortError());
  let worker: Worker;
  try {
    worker = new Worker(new URL("../workers/projectBundle.worker.ts", import.meta.url), {
      type: "module",
    });
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let lastProgress = 0;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      worker.terminate();
      callback();
    };
    const onAbort = (): void => finish(() => reject(abortError()));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    worker.onerror = (event) => finish(() => reject(new Error(event.message)));
    worker.onmessageerror = () =>
      finish(() => reject(new Error(t("bundle.workerUnreadable"))));
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const response = event.data;
      if (response.type === "progress") {
        lastProgress = Math.max(lastProgress, Math.max(0, Math.min(1, response.fraction)));
        emitProgress(options, request.type === "encode" ? "compressing" : "decompressing", lastProgress);
      } else if (response.type === "error") {
        finish(() => reject(new Error(response.message)));
      } else if (response.type === expectedType) {
        finish(() => resolve(response as T));
      }
    };
    try {
      worker.postMessage(request, transfer);
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

function referencedSampleIds(project: Project): string[] {
  return [...new Set(
    Object.values(project.clips)
      .filter((clip) => clip.type === "audio" && clip.sampleId)
      .map((clip) => clip.type === "audio" ? clip.sampleId : ""),
  )].filter(Boolean);
}

export async function exportProjectBundle(
  project: Project,
  options: ProjectBundleOptions = {},
): Promise<ProjectBundleExportResult> {
  const ids = referencedSampleIds(project);
  const validIds = ids.filter(isSha256SampleId);
  const samples: ProjectBundleSample[] = [];
  const missingSampleIds = new Set(ids.filter((id) => !isSha256SampleId(id)));
  if (ids.length === 0) emitProgress(options, "reading", 1);
  for (let index = 0; index < validIds.length; index += 1) {
    throwIfAborted(options.signal);
    const id = validIds[index];
    if (!id) continue;
    const blob = await getSample(id);
    throwIfAborted(options.signal);
    if (!blob || await sha256(blob) !== id) {
      missingSampleIds.add(id);
    } else {
      throwIfAborted(options.signal);
      const meta = getSampleMeta(id);
      samples.push({
        id,
        name: meta?.name ?? id,
        type: meta?.type || blob.type || "application/octet-stream",
        data: await blob.arrayBuffer(),
      });
    }
    emitProgress(options, "reading", validIds.length === 0 ? 1 : (index + 1) / validIds.length);
  }
  emitProgress(options, "reading", 1);

  throwIfAborted(options.signal);
  let encoded: ArrayBuffer;
  if (typeof Worker === "undefined") {
    encoded = Uint8Array.from(encodeProjectBundle(project, samples, Date.now(), {
      sampleIds: validIds,
      onProgress: (fraction) => emitProgress(options, "compressing", fraction),
    })).buffer;
  } else {
    const response = await runBundleWorker<{ type: "encoded"; data: ArrayBuffer }>(
      { type: "encode", project, samples, sampleIds: validIds, createdAt: Date.now() },
      samples.map((sample) => sample.data),
      "encoded",
      options,
    );
    encoded = response.data;
  }
  throwIfAborted(options.signal);
  return {
    blob: new Blob([encoded], { type: FLOWDAW_MIME_TYPE }),
    missingSampleIds: [...missingSampleIds],
  };
}

export async function importProjectBundle(
  blob: Blob,
  options: ProjectBundleOptions = {},
): Promise<ProjectBundleImportResult> {
  throwIfAborted(options.signal);
  if (blob.size > MAX_BUNDLE_BYTES) throw new Error(t("bundle.tooLarge"));
  emitProgress(options, "reading", 0);
  const input = await blob.arrayBuffer();
  throwIfAborted(options.signal);
  emitProgress(options, "reading", 1);
  const decoded = typeof Worker === "undefined"
    ? decodeProjectBundle(new Uint8Array(input), {
        onProgress: (fraction) => emitProgress(options, "decompressing", fraction),
      })
    : (await runBundleWorker<{ type: "decoded"; bundle: DecodedProjectBundle }>(
        { type: "decode", data: input },
        [input],
        "decoded",
        options,
      )).bundle;
  throwIfAborted(options.signal);

  // Validate and recover the project before allowing an archive to write any
  // sample payloads. Only samples still referenced by the recovered project are restored.
  const migration = migrateWithReport(decoded.project);
  const ids = referencedSampleIds(migration.project);
  const bundledById = new Map(decoded.samples.map((sample) => [sample.id, sample]));
  const missingSampleIds = new Set<string>();
  if (ids.length === 0) emitProgress(options, "restoring", 1);

  for (let index = 0; index < ids.length; index += 1) {
    throwIfAborted(options.signal);
    const id = ids[index];
    if (!id || !isSha256SampleId(id)) {
      if (id) missingSampleIds.add(id);
      continue;
    }
    const existing = await getSample(id);
    throwIfAborted(options.signal);
    if (existing) {
      if (await sha256(existing) !== id) missingSampleIds.add(id);
      emitProgress(options, "restoring", (index + 1) / ids.length);
      continue;
    }

    const sample = bundledById.get(id);
    if (!sample || decoded.missingSampleIds.includes(id)) {
      missingSampleIds.add(id);
      emitProgress(options, "restoring", (index + 1) / ids.length);
      continue;
    }
    const sampleBlob = new Blob([sample.data], { type: sample.type });
    const actualId = await sha256(sampleBlob);
    throwIfAborted(options.signal);
    if (actualId !== id) {
      missingSampleIds.add(id);
      emitProgress(options, "restoring", (index + 1) / ids.length);
      continue;
    }
    try {
      const storedId = await putSample(sampleBlob, sample.name);
      if (storedId !== id) missingSampleIds.add(id);
    } catch {
      missingSampleIds.add(id);
    }
    emitProgress(options, "restoring", (index + 1) / ids.length);
  }

  return {
    ...migration,
    missingSampleIds: [...missingSampleIds],
  };
}
