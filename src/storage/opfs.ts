import { engine } from "@/audio/engine";
import { putSampleMeta, getAllSampleMeta } from "./indexeddb";

const SAMPLE_DIR = "samples";

export async function loadSampleMetadata(): Promise<void> {
  try {
    const all = await getAllSampleMeta();
    for (const m of all) {
      metaCache.set(m.id, { name: m.name, size: m.size, duration: m.duration, type: m.type });
    }
  } catch {
    /* noop */
  }
}

interface NavStorage {
  getDirectory?: () => Promise<FileSystemDirectoryHandle>;
}

async function rootDir(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof navigator === "undefined" || !navigator.storage) return null;
  const ns = navigator.storage as unknown as NavStorage;
  if (!ns.getDirectory) return null;
  return await ns.getDirectory();
}

async function ensureDir(): Promise<FileSystemDirectoryHandle | null> {
  const root = await rootDir();
  if (!root) return null;
  return await root.getDirectoryHandle(SAMPLE_DIR, { create: true });
}

export async function sha256(blob: Blob): Promise<string> {
  const ab = await blob.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", ab);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const decodedCache = new Map<string, AudioBuffer>();
const decodedInflight = new Map<string, Promise<AudioBuffer | null>>();
const decodedRequestTokens = new Map<string, symbol>();
const metaCache = new Map<string, { name: string; size: number; duration: number; type: string }>();

export interface SampleMeta {
  id: string;
  name: string;
  size: number;
  duration: number;
  type: string;
}

export async function putSample(file: Blob, originalName: string): Promise<string> {
  const id = await sha256(file);
  const dir = await ensureDir();
  if (dir) {
    try {
      await dir.getFileHandle(id, { create: false });
      // already exists
    } catch {
      const fh = await dir.getFileHandle(id, { create: true });
      const w = await fh.createWritable();
      await w.write(file);
      await w.close();
    }
    // store name + duration via decode
  }
  // decode for meta
  if (!engine.ctx) await engine.init();
  const buf = await engine.ctx!.decodeAudioData(await file.arrayBuffer());
  primeDecodedSampleCache(id, buf);
  const meta = {
    name: originalName,
    size: file.size,
    duration: buf.duration,
    type: file.type || "audio/wav",
  };
  metaCache.set(id, meta);
  try {
    await putSampleMeta(id, meta);
  } catch {
    /* noop */
  }
  return id;
}

export async function getSample(id: string): Promise<Blob | null> {
  const dir = await ensureDir();
  if (!dir) return null;
  try {
    const fh = await dir.getFileHandle(id, { create: false });
    const f = await fh.getFile();
    return f;
  } catch {
    return null;
  }
}

/** Check OPFS presence without materializing the file Blob. */
export async function hasSample(id: string): Promise<boolean> {
  if (!id) return false;
  try {
    const dir = await ensureDir();
    if (!dir) return false;
    await dir.getFileHandle(id, { create: false });
    return true;
  } catch {
    return false;
  }
}

/**
 * Read a decoded sample without entering the asynchronous storage path.
 * Scheduling code uses this at the lookahead boundary so a cache miss cannot
 * make an event late while OPFS or decodeAudioData is pending.
 */
export function getDecodedSampleSync(id: string): AudioBuffer | null {
  if (!id) return null;
  return decodedCache.get(id) ?? null;
}

/**
 * Populate the shared decoded cache from imports, recordings, or focused
 * tests. Keeping this as a typed API avoids exposing the mutable Map itself.
 */
export function primeDecodedSampleCache(id: string, buffer: AudioBuffer): void {
  if (!id) return;
  decodedInflight.delete(id);
  decodedRequestTokens.delete(id);
  decodedCache.set(id, buffer);
}

/** Clear decoded data while leaving persisted samples and metadata intact. */
export function clearDecodedSampleCache(): void {
  decodedInflight.clear();
  decodedRequestTokens.clear();
  decodedCache.clear();
}

/**
 * Warm or retrieve a decoded sample. Concurrent callers share the exact same
 * Promise, so prefetch and waveform work never duplicate OPFS reads/decodes.
 */
export function getDecodedSample(id: string): Promise<AudioBuffer | null> {
  if (!id) return Promise.resolve(null);

  const cached = getDecodedSampleSync(id);
  if (cached) return Promise.resolve(cached);

  const pending = decodedInflight.get(id);
  if (pending) return pending;

  const requestToken = Symbol(id);
  const request = (async () => {
    const blob = await getSample(id);
    if (!blob) return null;
    if (!engine.ctx) await engine.init();
    const context = engine.ctx;
    if (!context) return null;
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());

    // A cache reset/prime invalidates this request. Its original caller may
    // still use the result, but stale asynchronous work must not repopulate the
    // shared cache after that boundary.
    if (decodedRequestTokens.get(id) === requestToken) {
      decodedCache.set(id, buffer);
    }
    return buffer;
  })().finally(() => {
    if (decodedRequestTokens.get(id) === requestToken) {
      decodedInflight.delete(id);
      decodedRequestTokens.delete(id);
    }
  });

  decodedRequestTokens.set(id, requestToken);
  decodedInflight.set(id, request);
  return request;
}

export async function listSamples(): Promise<SampleMeta[]> {
  const dir = await ensureDir();
  if (!dir) return [];
  const out: SampleMeta[] = [];
  // OPFS directory iteration uses async iterator on entries()
  const anyDir = dir as unknown as { values: () => AsyncIterable<FileSystemHandle> };
  for await (const h of anyDir.values()) {
    if (h.kind !== "file") continue;
    const meta = metaCache.get(h.name) ?? { name: h.name, size: 0, duration: 0, type: "" };
    out.push({ id: h.name, ...meta });
  }
  return out;
}

export function getSampleMeta(id: string): SampleMeta | null {
  const m = metaCache.get(id);
  if (!m) return null;
  return { id, ...m };
}

export function rememberMeta(id: string, meta: Omit<SampleMeta, "id">): void {
  metaCache.set(id, meta);
}
