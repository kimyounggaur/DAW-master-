import { FLOWDAW_MIME_TYPE } from "./projectBundleCodec";
import { t } from "@/i18n";

export interface ProjectWritableStream {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
  abort?: (reason?: unknown) => Promise<void>;
}

export interface ProjectFileHandle {
  readonly name: string;
  createWritable(): Promise<ProjectWritableStream>;
}

interface ProjectFilePickerOptions {
  suggestedName: string;
  types: Array<{
    description: string;
    accept: Record<string, string[]>;
  }>;
}

type ProjectFilePickerWindow = Window & {
  showSaveFilePicker?: (options: ProjectFilePickerOptions) => Promise<ProjectFileHandle>;
};

function abortError(): DOMException {
  return new DOMException("File selection was cancelled.", "AbortError");
}

export function ensureFlowDawExtension(value: string): string {
  const trimmed = value.trim().replace(/\.flowdaw$/i, "");
  const withoutControlCharacters = Array.from(trimmed, (character) =>
    character.charCodeAt(0) < 32 ? "_" : character,
  ).join("");
  const safe = withoutControlCharacters
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 100);
  return `${safe || "flowdaw-project"}.flowdaw`;
}

export function isFlowDawFile(file: Pick<File, "name" | "type">): boolean {
  return file.name.toLowerCase().endsWith(".flowdaw") || file.type === FLOWDAW_MIME_TYPE;
}

export function supportsProjectFilePicker(target: Window = window): boolean {
  return typeof (target as ProjectFilePickerWindow).showSaveFilePicker === "function";
}

export async function pickProjectFileHandle(
  suggestedName: string,
  target: Window = window,
): Promise<ProjectFileHandle> {
  const picker = (target as ProjectFilePickerWindow).showSaveFilePicker;
  if (!picker) throw new Error(t("project.fileAccessUnavailable"));
  const handle = await picker.call(target, {
    suggestedName: ensureFlowDawExtension(suggestedName),
    types: [
      {
        description: t("project.defaultShareTitle"),
        accept: { [FLOWDAW_MIME_TYPE]: [".flowdaw"] },
      },
    ],
  });
  if (!handle) throw abortError();
  return handle;
}

export async function writeProjectFile(handle: ProjectFileHandle, blob: Blob): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    try {
      await writable.abort?.(error);
    } catch {
      // Preserve the original write error; abort is best-effort cleanup.
    }
    throw error;
  }
}

/**
 * Trigger a browser download and revoke its temporary URL on the next task,
 * after the browser has consumed the click.
 */
export function downloadProjectFile(
  blob: Blob,
  fileName: string,
  target: Document = document,
): () => void {
  const url = URL.createObjectURL(blob);
  let revoked = false;
  const revoke = (): void => {
    if (revoked) return;
    revoked = true;
    URL.revokeObjectURL(url);
  };
  const anchor = target.createElement("a");
  anchor.href = url;
  anchor.download = ensureFlowDawExtension(fileName);
  anchor.hidden = true;
  target.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(revoke, 0);
  }
  return revoke;
}
