import type { Project } from "@/model/project";
import { listRevisions, pushRevision } from "./indexeddb";

export const REVISION_SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;
export const RECOVERY_SESSION_STORAGE_KEY = "flowdaw:recovery-session:v1";

export interface RevisionSnapshot {
  projectId: string;
  rev: number;
  ts: number;
  project: Project;
}

export interface RecoveryCandidate {
  projectId: string;
  revision: number;
  snapshotAt: number;
  project: Project;
  isNewerThanCurrentProject: boolean;
}

export interface RecoverySessionMarker {
  version: 1;
  sessionId: string;
  projectId: string;
  startedAt: number;
  clean: boolean;
  closedAt?: number;
}

export interface RecoveryPersistence {
  listRevisions: (projectId: string) => Promise<RevisionSnapshot[]>;
  pushRevision: (project: Project) => Promise<void>;
}

export interface RecoverySessionOptions {
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  now?: () => number;
  sessionId?: () => string;
}

export interface RecoverySessionHandle {
  previousSession: RecoverySessionMarker | null;
  currentSession: RecoverySessionMarker;
  markClean: () => void;
  dispose: () => void;
}

const defaultPersistence: RecoveryPersistence = {
  listRevisions,
  pushRevision,
};

function browserStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function parseSessionMarker(raw: string | null): RecoverySessionMarker | null {
  if (!raw) return null;
  try {
    const marker = JSON.parse(raw) as Partial<RecoverySessionMarker>;
    if (
      marker.version !== 1 ||
      typeof marker.sessionId !== "string" ||
      typeof marker.projectId !== "string" ||
      typeof marker.startedAt !== "number" ||
      !Number.isFinite(marker.startedAt) ||
      typeof marker.clean !== "boolean"
    ) {
      return null;
    }
    const result: RecoverySessionMarker = {
      version: 1,
      sessionId: marker.sessionId,
      projectId: marker.projectId,
      startedAt: marker.startedAt,
      clean: marker.clean,
    };
    if (typeof marker.closedAt === "number" && Number.isFinite(marker.closedAt)) {
      result.closedAt = marker.closedAt;
    }
    return result;
  } catch {
    return null;
  }
}

function readSessionMarker(
  storage: Pick<Storage, "getItem" | "setItem"> | null,
): RecoverySessionMarker | null {
  if (!storage) return null;
  try {
    return parseSessionMarker(storage.getItem(RECOVERY_SESSION_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeSessionMarker(
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  marker: RecoverySessionMarker,
): void {
  if (!storage) return;
  try {
    storage.setItem(RECOVERY_SESSION_STORAGE_KEY, JSON.stringify(marker));
  } catch {
    // Recovery metadata is best effort and must never block project loading.
  }
}

function makeSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Mark the current session dirty immediately and return the preceding marker.
 * `dispose` records a clean shutdown and removes the installed global listener.
 */
export function startRecoverySession(
  projectId: string,
  options: RecoverySessionOptions = {},
): RecoverySessionHandle {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const now = options.now ?? Date.now;
  const previousSession = readSessionMarker(storage);
  const currentSession: RecoverySessionMarker = {
    version: 1,
    sessionId: options.sessionId?.() ?? makeSessionId(),
    projectId,
    startedAt: now(),
    clean: false,
  };
  writeSessionMarker(storage, currentSession);

  let disposed = false;
  const markClean = (): void => {
    if (disposed) return;
    const stored = readSessionMarker(storage);
    if (stored && stored.sessionId !== currentSession.sessionId) return;
    const cleanMarker: RecoverySessionMarker = {
      ...currentSession,
      clean: true,
      closedAt: now(),
    };
    writeSessionMarker(storage, cleanMarker);
  };
  const onPageHide = (): void => markClean();
  if (typeof window !== "undefined") window.addEventListener("pagehide", onPageHide);

  return {
    previousSession,
    currentSession,
    markClean,
    dispose: () => {
      if (disposed) return;
      markClean();
      disposed = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
      }
    },
  };
}

function latestRevision(revisions: readonly RevisionSnapshot[]): RevisionSnapshot | null {
  let latest: RevisionSnapshot | null = null;
  for (const revision of revisions) {
    if (!latest || revision.ts > latest.ts) latest = revision;
  }
  return latest;
}

export async function captureRevisionSnapshotIfDue(
  project: Project,
  now = Date.now(),
  persistence: RecoveryPersistence = defaultPersistence,
): Promise<boolean> {
  const latest = latestRevision(await persistence.listRevisions(project.id));
  if (latest && now - latest.ts < REVISION_SNAPSHOT_INTERVAL_MS) return false;
  await persistence.pushRevision(project);
  return true;
}

/** Start a serialized five-minute IndexedDB snapshot loop. */
export function startRevisionSnapshots(
  getProject: () => Project,
  persistence: RecoveryPersistence = defaultPersistence,
  intervalMs = REVISION_SNAPSHOT_INTERVAL_MS,
): () => void {
  let stopped = false;
  let running = false;
  let lastCapturedProject: Project | null = null;

  const capture = async (): Promise<void> => {
    if (stopped || running) return;
    const project = getProject();
    if (project === lastCapturedProject) return;
    running = true;
    try {
      if (await captureRevisionSnapshotIfDue(project, Date.now(), persistence)) {
        lastCapturedProject = project;
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void capture().catch(() => undefined);
  }, Math.max(1000, intervalMs));
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export async function findRecoveryCandidate(
  projectId: string,
  currentProjectUpdatedAt: number,
  previousSession: RecoverySessionMarker | null,
  persistence: RecoveryPersistence = defaultPersistence,
): Promise<RecoveryCandidate | null> {
  if (
    !previousSession ||
    previousSession.clean ||
    previousSession.projectId !== projectId
  ) {
    return null;
  }
  const latest = latestRevision(await persistence.listRevisions(projectId));
  if (!latest) return null;
  return {
    projectId,
    revision: latest.rev,
    snapshotAt: latest.ts,
    project: latest.project,
    isNewerThanCurrentProject: latest.ts > currentProjectUpdatedAt,
  };
}
