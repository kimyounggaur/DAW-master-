import { create } from "zustand";
import type { ProjectBundleProgress } from "@/storage/projectBundle";
import type { RecentProjectSummary } from "@/storage/recentProjects";

export type ProjectFileOperationKind = "opening" | "saving" | "saving-as" | "exporting" | "sharing";
export type ProjectFileOperationPhase = ProjectBundleProgress["phase"] | "preparing" | "writing";

export interface ProjectFileOperation {
  kind: ProjectFileOperationKind;
  phase: ProjectFileOperationPhase;
  fraction: number;
  cancelling: boolean;
}

export interface ProjectFileNotice {
  kind: "info" | "warning";
  message: string;
}

export interface ProjectFileState {
  dirty: boolean;
  currentFileName: string | null;
  dragActive: boolean;
  operation: ProjectFileOperation | null;
  recentProjects: RecentProjectSummary[];
  recentLoading: boolean;
  notice: ProjectFileNotice | null;
}

export const INITIAL_PROJECT_FILE_STATE: ProjectFileState = {
  dirty: false,
  currentFileName: null,
  dragActive: false,
  operation: null,
  recentProjects: [],
  recentLoading: false,
  notice: null,
};

export const useProjectFileStore = create<ProjectFileState>()(() => ({
  ...INITIAL_PROJECT_FILE_STATE,
}));

export function resetProjectFileStore(): void {
  useProjectFileStore.setState({ ...INITIAL_PROJECT_FILE_STATE }, true);
}
