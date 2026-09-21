import type { Project } from "@/model/project";
import { migrateWithReport } from "@/model/migrations";
import { useProjectStore } from "@/state/projectStore";
import { useRecoveryNoticeStore } from "@/state/recoveryNoticeStore";
import { useUiStore } from "@/state/uiStore";
import { t } from "@/i18n";
import {
  getLatestProject,
  getProject,
  listRevisions,
  putProject,
  pushRevision,
} from "./indexeddb";

export const AUTOSAVE_DEBOUNCE_MS = 2000;
export const REVISION_INTERVAL_MS = 5 * 60 * 1000;
const SAVED_INDICATOR_MS = 2000;

const lastRevisionAt = new Map<string, number>();

async function revisionTimestamp(projectId: string): Promise<number> {
  const known = lastRevisionAt.get(projectId);
  if (known !== undefined) return known;
  const revisions = await listRevisions(projectId);
  const latest = revisions.reduce((max, revision) => Math.max(max, revision.ts), 0);
  lastRevisionAt.set(projectId, latest);
  return latest;
}

async function persistProject(projectRef: Project, savedAt: number): Promise<void> {
  const project: Project = {
    ...projectRef,
    meta: { ...projectRef.meta, updatedAt: savedAt },
  };
  await putProject(project);

  const previousRevisionAt = await revisionTimestamp(project.id);
  if (savedAt - previousRevisionAt >= REVISION_INTERVAL_MS) {
    await pushRevision(project);
    lastRevisionAt.set(project.id, savedAt);
  }
}

export function startAutosave(): () => void {
  let observedProject = useProjectStore.getState().project;
  let pendingProject: Project | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let saveChain = Promise.resolve();

  const setSaveState = useUiStore.getState().setSaveState;

  const save = (project: Project) => {
    saveChain = saveChain.then(async () => {
      if (stopped) return;
      setSaveState("saving");
      try {
        await persistProject(project, Date.now());
        if (stopped) return;
        if (project !== observedProject) {
          setSaveState("idle");
          return;
        }
        setSaveState("saved");
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          if (!stopped && useUiStore.getState().saveState === "saved") {
            setSaveState("idle");
          }
        }, SAVED_INDICATOR_MS);
      } catch (error) {
        console.warn("autosave failed", error);
        if (stopped) return;
        setSaveState("error");
        useUiStore.getState().showToast(t("autosave.failedRetry"), "error");
      }
    });
  };

  const flushPending = () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const project = pendingProject;
    pendingProject = null;
    if (project) save(project);
  };

  const schedule = (project: Project) => {
    pendingProject = project;
    if (useUiStore.getState().saveState !== "saving") setSaveState("idle");
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(flushPending, AUTOSAVE_DEBOUNCE_MS);
  };

  const unsubscribe = useProjectStore.subscribe((state) => {
    if (state.project === observedProject) return;
    observedProject = state.project;
    schedule(state.project);
  });

  const beforeUnload = () => flushPending();
  window.addEventListener("beforeunload", beforeUnload);

  return () => {
    stopped = true;
    unsubscribe();
    window.removeEventListener("beforeunload", beforeUnload);
    if (saveTimer) clearTimeout(saveTimer);
    if (idleTimer) clearTimeout(idleTimer);
    saveTimer = null;
    idleTimer = null;
    pendingProject = null;
    setSaveState("idle");
  };
}

async function loadRevisionTimestamp(projectId: string): Promise<void> {
  try {
    await revisionTimestamp(projectId);
  } catch (error) {
    // Revision recovery is optional; failure must not prevent the project load.
    console.warn("revision metadata load failed", error);
  }
}

export async function loadLatestProject(): Promise<boolean> {
  try {
    const projectId = new URLSearchParams(location.search).get("p");
    const project = projectId ? await getProject(projectId) : await getLatestProject();
    if (!project) return false;
    const migration = migrateWithReport(project);
    useProjectStore.getState().loadProject(migration.project);
    useRecoveryNoticeStore.getState().setMigrationIssues(migration.issues);
    useUiStore.getState().setSaveState("idle");
    if (migration.recovered) {
      useUiStore.getState().showToast(
        t("autosave.recoveredWithSkipped", { count: migration.issues.length }),
        "error",
      );
    }
    await loadRevisionTimestamp(migration.project.id);
    return true;
  } catch (error) {
    console.warn("loadLatestProject failed", error);
    useUiStore.getState().showToast(
      error instanceof Error
        ? t("autosave.restoreFailedWithReason", { reason: error.message })
        : t("autosave.restoreFailed"),
      "error",
    );
    return false;
  }
}
