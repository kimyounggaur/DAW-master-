import type { MigrationResult } from "@/model/migrations";
import { migrateWithReport } from "@/model/migrations";
import { t } from "@/i18n";
import { getProject, listProjects } from "./indexeddb";

export interface RecentProjectSummary {
  id: string;
  title: string;
  updatedAt: number;
  trackCount: number;
}

export async function listRecentProjectSummaries(limit = 6): Promise<RecentProjectSummary[]> {
  const projects = await listProjects();
  return projects
    .map((record) => ({
      id: record.id,
      title: record.title || t("project.untitled"),
      updatedAt: record.updatedAt,
      trackCount: record.project.tracks.filter(
        (track) => track.type !== "master" && track.name !== "Metronome",
      ).length,
    }))
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, Math.max(0, limit));
}

export async function loadRecentProject(projectId: string): Promise<MigrationResult | null> {
  const project = await getProject(projectId);
  return project ? migrateWithReport(project) : null;
}
