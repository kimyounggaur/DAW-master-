import { downloadProjectFile } from "./projectFile";
import { t } from "@/i18n";

export interface PreparedProjectShare {
  file: File;
  projectTitle: string;
}

export type ProjectShareResult = "shared" | "downloaded" | "cancelled";

type FileShareNavigator = Partial<Pick<Navigator, "canShare" | "share">>;

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export function canShareProjectFile(
  prepared: PreparedProjectShare,
  target: FileShareNavigator = navigator,
): boolean {
  if (typeof target.share !== "function") return false;
  if (typeof target.canShare !== "function") return true;
  try {
    return target.canShare({ files: [prepared.file] });
  } catch {
    return false;
  }
}

export async function shareOrDownloadProject(
  prepared: PreparedProjectShare,
  targetNavigator: FileShareNavigator = navigator,
  targetDocument: Document = document,
): Promise<ProjectShareResult> {
  if (canShareProjectFile(prepared, targetNavigator)) {
    try {
      await targetNavigator.share?.({
        files: [prepared.file],
        title: prepared.projectTitle,
        text: t("project.defaultShareTitle"),
      });
      return "shared";
    } catch (error) {
      if (isAbortError(error)) return "cancelled";
    }
  }

  downloadProjectFile(prepared.file, prepared.file.name, targetDocument);
  return "downloaded";
}
