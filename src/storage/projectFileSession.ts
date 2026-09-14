import type { Project } from "@/model/project";
import { seek } from "@/audio/positionBus";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectFileStore, type ProjectFileOperationKind } from "@/state/projectFileStore";
import { useProjectStore } from "@/state/projectStore";
import { useRecoveryNoticeStore } from "@/state/recoveryNoticeStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore } from "@/state/uiStore";
import { putProject } from "./indexeddb";
import {
  exportProjectBundle,
  importProjectBundle,
  type ProjectBundleProgress,
} from "./projectBundle";
import {
  downloadProjectFile,
  ensureFlowDawExtension,
  isFlowDawFile,
  pickProjectFileHandle,
  supportsProjectFilePicker,
  writeProjectFile,
  type ProjectFileHandle,
} from "./projectFile";
import { listRecentProjectSummaries, loadRecentProject } from "./recentProjects";

export type ProjectSaveMode = "save" | "save-as" | "export";

let cleanProject: Project | null = null;
let currentHandle: ProjectFileHandle | null = null;
let activeController: AbortController | null = null;
let recentRequestId = 0;

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function showToast(message: string, kind: "info" | "error" | "success" = "info"): void {
  useUiStore.getState().showToast(message, kind);
}

function markClean(
  project: Project,
  handle: ProjectFileHandle | null,
  fileName: string | null,
): void {
  cleanProject = project;
  currentHandle = handle;
  useProjectFileStore.setState({
    dirty: useProjectStore.getState().project !== project,
    currentFileName: fileName,
  });
}

export function markCurrentProjectFileClean(): void {
  markClean(useProjectStore.getState().project, null, null);
}

function markCurrentProjectDirty(): void {
  cleanProject = null;
  currentHandle = null;
  useProjectFileStore.setState({ dirty: true, currentFileName: null });
}

function confirmDiscardChanges(): boolean {
  if (!useProjectFileStore.getState().dirty) return true;
  return window.confirm("저장되지 않은 변경 사항을 버리고 계속할까요?");
}

function prepareProjectReplacement(): void {
  useTransportStore.getState().stop();
  seek(0);
  useHistoryStore.getState().clear();
  useUiStore.getState().selectTrack(null);
}

function beginOperation(kind: ProjectFileOperationKind): AbortController | null {
  if (activeController) {
    showToast("다른 파일 작업이 진행 중입니다.", "info");
    return null;
  }
  const controller = new AbortController();
  activeController = controller;
  useProjectFileStore.setState({
    operation: {
      kind,
      phase: "preparing",
      fraction: 0,
      cancelling: false,
    },
    dragActive: false,
    notice: null,
  });
  return controller;
}

function mappedProgress(kind: ProjectFileOperationKind, progress: ProjectBundleProgress): number {
  const fraction = Math.max(0, Math.min(1, progress.fraction));
  if (kind === "opening") {
    if (progress.phase === "decompressing") return fraction * 0.68;
    if (progress.phase === "restoring") return 0.68 + fraction * 0.27;
    return fraction * 0.95;
  }
  if (progress.phase === "reading") return fraction * 0.32;
  if (progress.phase === "compressing") return 0.32 + fraction * 0.58;
  return fraction * 0.9;
}

function reportProgress(
  controller: AbortController,
  kind: ProjectFileOperationKind,
  progress: ProjectBundleProgress,
): void {
  if (activeController !== controller || controller.signal.aborted) return;
  useProjectFileStore.setState((state) => {
    if (!state.operation) return state;
    return {
      operation: {
        ...state.operation,
        phase: progress.phase,
        fraction: Math.max(state.operation.fraction, mappedProgress(kind, progress)),
      },
    };
  });
}

function reportWriting(controller: AbortController): void {
  if (activeController !== controller || controller.signal.aborted) return;
  useProjectFileStore.setState((state) => ({
    operation: state.operation ? { ...state.operation, phase: "writing", fraction: 0.95 } : null,
  }));
}

function finishOperation(controller: AbortController): void {
  if (activeController !== controller) return;
  activeController = null;
  useProjectFileStore.setState({ operation: null });
}

async function persistLocally(project: Project): Promise<void> {
  try {
    await putProject(project);
  } catch (error) {
    // The file operation succeeded; autosave can retry IndexedDB later.
    console.warn("local project persistence failed", error);
  }
}

function publishOpenNotice(
  recovered: boolean,
  issueCount: number,
  missingSampleCount: number,
): void {
  const messages: string[] = [];
  if (recovered) messages.push(`손상된 항목 ${issueCount}개를 복구 모드로 건너뛰었습니다.`);
  if (missingSampleCount > 0) messages.push(`누락된 샘플 ${missingSampleCount}개를 확인하세요.`);
  if (messages.length === 0) {
    useProjectFileStore.setState({ notice: null });
    showToast("프로젝트를 열었습니다.", "success");
    return;
  }
  const message = messages.join(" ");
  useProjectFileStore.setState({ notice: { kind: "warning", message } });
  showToast(message, "error");
}

export async function openProjectBundleFile(file: File): Promise<boolean> {
  if (!isFlowDawFile(file)) {
    showToast(".flowdaw 프로젝트 파일을 선택하세요.", "error");
    return false;
  }
  if (!confirmDiscardChanges()) return false;
  const controller = beginOperation("opening");
  if (!controller) return false;

  try {
    const result = await importProjectBundle(file, {
      signal: controller.signal,
      onProgress: (progress) => reportProgress(controller, "opening", progress),
    });
    if (controller.signal.aborted) return false;
    prepareProjectReplacement();
    useProjectStore.getState().loadProject(result.project);
    useRecoveryNoticeStore.getState().setMigrationIssues(result.issues);
    markClean(result.project, null, file.name);
    await persistLocally(result.project);
    publishOpenNotice(result.recovered, result.issues.length, result.missingSampleIds.length);
    void refreshRecentProjects();
    return true;
  } catch (error) {
    if (isAbortError(error)) showToast("프로젝트 열기를 취소했습니다.", "info");
    else {
      console.warn("project import failed", error);
      showToast(
        error instanceof Error ? error.message : "프로젝트 파일을 열지 못했습니다.",
        "error",
      );
    }
    return false;
  } finally {
    finishOperation(controller);
  }
}

export async function openRecentProject(projectId: string): Promise<boolean> {
  if (!confirmDiscardChanges()) return false;
  const controller = beginOperation("opening");
  if (!controller) return false;
  try {
    const result = await loadRecentProject(projectId);
    if (!result) throw new Error("최근 프로젝트를 찾지 못했습니다.");
    if (controller.signal.aborted) return false;
    prepareProjectReplacement();
    useProjectStore.getState().loadProject(result.project);
    useRecoveryNoticeStore.getState().setMigrationIssues(result.issues);
    markClean(result.project, null, null);
    publishOpenNotice(result.recovered, result.issues.length, 0);
    return true;
  } catch (error) {
    if (isAbortError(error)) showToast("프로젝트 열기를 취소했습니다.", "info");
    else {
      console.warn("recent project load failed", error);
      showToast(
        error instanceof Error ? error.message : "최근 프로젝트를 열지 못했습니다.",
        "error",
      );
    }
    return false;
  } finally {
    finishOperation(controller);
  }
}

export function createNewProject(): boolean {
  if (!confirmDiscardChanges()) return false;
  prepareProjectReplacement();
  useProjectStore.getState().createEmptyProject();
  useRecoveryNoticeStore.getState().setMigrationIssues([]);
  markCurrentProjectDirty();
  useProjectFileStore.setState({ notice: null });
  showToast("새 프로젝트를 만들었습니다.", "success");
  return true;
}

async function chooseSaveHandle(
  mode: ProjectSaveMode,
  suggestedName: string,
): Promise<ProjectFileHandle | null> {
  if (mode === "export") return null;
  if (mode === "save" && currentHandle) return currentHandle;
  if (!supportsProjectFilePicker()) return null;
  return pickProjectFileHandle(suggestedName);
}

export async function saveProjectFile(mode: ProjectSaveMode): Promise<boolean> {
  if (activeController) {
    showToast("다른 파일 작업이 진행 중입니다.", "info");
    return false;
  }
  const project = useProjectStore.getState().project;
  const persistedProject: Project = {
    ...project,
    meta: { ...project.meta, updatedAt: Date.now() },
  };
  const suggestedName = ensureFlowDawExtension(project.meta.title);
  let handle: ProjectFileHandle | null;
  try {
    // Picker invocation remains in the original click gesture, before encoding.
    handle = await chooseSaveHandle(mode, suggestedName);
  } catch (error) {
    if (!isAbortError(error)) {
      console.warn("project file picker failed", error);
      showToast("저장 위치를 선택하지 못했습니다.", "error");
    }
    return false;
  }

  const kind: ProjectFileOperationKind =
    mode === "export" ? "exporting" : mode === "save-as" ? "saving-as" : "saving";
  const controller = beginOperation(kind);
  if (!controller) return false;

  try {
    const result = await exportProjectBundle(persistedProject, {
      signal: controller.signal,
      onProgress: (progress) => reportProgress(controller, kind, progress),
    });
    if (controller.signal.aborted) return false;
    reportWriting(controller);
    if (handle) await writeProjectFile(handle, result.blob);
    else downloadProjectFile(result.blob, suggestedName);
    if (controller.signal.aborted) return false;

    if (mode !== "export") {
      markClean(project, handle, handle?.name ?? suggestedName);
      await persistLocally(persistedProject);
      void refreshRecentProjects();
    }
    if (result.missingSampleIds.length > 0) {
      const message = `프로젝트를 저장했지만 샘플 ${result.missingSampleIds.length}개를 찾지 못했습니다.`;
      useProjectFileStore.setState({ notice: { kind: "warning", message } });
      showToast(message, "error");
    } else {
      showToast(
        mode === "export" ? "프로젝트를 내보냈습니다." : "프로젝트를 저장했습니다.",
        "success",
      );
    }
    return true;
  } catch (error) {
    if (isAbortError(error)) showToast("프로젝트 저장을 취소했습니다.", "info");
    else {
      console.warn("project file save failed", error);
      showToast("프로젝트 파일을 저장하지 못했습니다.", "error");
    }
    return false;
  } finally {
    finishOperation(controller);
  }
}

export function cancelProjectFileOperation(): void {
  if (!activeController) return;
  useProjectFileStore.setState((state) => ({
    operation: state.operation ? { ...state.operation, cancelling: true } : null,
  }));
  activeController.abort();
}

export function dismissProjectFileNotice(): void {
  useProjectFileStore.setState({ notice: null });
}

export async function refreshRecentProjects(): Promise<void> {
  const requestId = ++recentRequestId;
  useProjectFileStore.setState({ recentLoading: true });
  try {
    const recentProjects = await listRecentProjectSummaries();
    if (requestId === recentRequestId) {
      useProjectFileStore.setState({ recentProjects });
    }
  } catch (error) {
    console.warn("recent project list failed", error);
    if (requestId === recentRequestId) {
      useProjectFileStore.setState({ recentProjects: [] });
    }
  } finally {
    if (requestId === recentRequestId) {
      useProjectFileStore.setState({ recentLoading: false });
    }
  }
}

function firstFlowDawFile(dataTransfer: DataTransfer | null): File | null {
  if (!dataTransfer) return null;
  return Array.from(dataTransfer.files).find(isFlowDawFile) ?? null;
}

function carriesFiles(dataTransfer: DataTransfer | null): boolean {
  return Boolean(
    dataTransfer && (dataTransfer.types.includes("Files") || dataTransfer.files.length > 0),
  );
}

export function installProjectFileSession(target: Window = window): () => void {
  const initialProject = useProjectStore.getState().project;
  if (cleanProject === null) markClean(initialProject, null, null);
  let observedProject = initialProject;
  let dragDepth = 0;

  const unsubscribe = useProjectStore.subscribe((state) => {
    if (state.project === observedProject) return;
    observedProject = state.project;
    useProjectFileStore.setState({ dirty: state.project !== cleanProject });
  });
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!useProjectFileStore.getState().dirty) return;
    event.preventDefault();
    event.returnValue = "";
  };
  const onDragEnter = (event: DragEvent): void => {
    if (!carriesFiles(event.dataTransfer)) return;
    dragDepth += 1;
    event.preventDefault();
    useProjectFileStore.setState({ dragActive: true });
  };
  const onDragOver = (event: DragEvent): void => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave = (event: DragEvent): void => {
    if (!carriesFiles(event.dataTransfer)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) useProjectFileStore.setState({ dragActive: false });
  };
  const onDrop = (event: DragEvent): void => {
    const file = firstFlowDawFile(event.dataTransfer);
    dragDepth = 0;
    useProjectFileStore.setState({ dragActive: false });
    if (!file) return;
    event.preventDefault();
    void openProjectBundleFile(file);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    void saveProjectFile(event.shiftKey ? "save-as" : "save");
  };

  target.addEventListener("beforeunload", onBeforeUnload);
  target.addEventListener("dragenter", onDragEnter);
  target.addEventListener("dragover", onDragOver);
  target.addEventListener("dragleave", onDragLeave);
  target.addEventListener("drop", onDrop);
  target.addEventListener("keydown", onKeyDown);
  return () => {
    unsubscribe();
    target.removeEventListener("beforeunload", onBeforeUnload);
    target.removeEventListener("dragenter", onDragEnter);
    target.removeEventListener("dragover", onDragOver);
    target.removeEventListener("dragleave", onDragLeave);
    target.removeEventListener("drop", onDrop);
    target.removeEventListener("keydown", onKeyDown);
    useProjectFileStore.setState({ dragActive: false });
    activeController?.abort();
    activeController = null;
    useProjectFileStore.setState({ operation: null });
  };
}

export function resetProjectFileSession(): void {
  cleanProject = null;
  currentHandle = null;
  activeController?.abort();
  activeController = null;
  recentRequestId += 1;
}
