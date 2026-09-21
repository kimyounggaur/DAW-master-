import { FileArchive, UploadCloud, X } from "lucide-react";
import { useProjectFileStore, type ProjectFileOperation } from "@/state/projectFileStore";
import { cancelProjectFileOperation, dismissProjectFileNotice } from "@/storage/projectFileSession";
import { t } from "@/i18n";
import s from "./ProjectFileOverlay.module.css";

function operationTitle(operation: ProjectFileOperation): string {
  if (operation.kind === "opening") return t("file.opening");
  if (operation.kind === "exporting") return t("file.exporting");
  if (operation.kind === "sharing") return t("file.preparingShare");
  return t("file.saving");
}

function phaseLabel(operation: ProjectFileOperation): string {
  if (operation.cancelling) return t("file.safelyCancelling");
  if (operation.phase === "reading") return t("file.readingSamples");
  if (operation.phase === "compressing") return t("file.compressingProject");
  if (operation.phase === "decompressing") return t("file.inspectingProject");
  if (operation.phase === "restoring") return t("file.restoringSamples");
  if (operation.phase === "writing") return t("file.writing");
  return t("file.preparing");
}

export function ProjectFileOverlay() {
  const dragActive = useProjectFileStore((state) => state.dragActive);
  const operation = useProjectFileStore((state) => state.operation);
  const notice = useProjectFileStore((state) => state.notice);

  return (
    <>
      {notice ? (
        <div className={`${s.notice} ${notice.kind === "warning" ? s.warning : ""}`} role="status">
          <FileArchive size={16} aria-hidden="true" />
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={dismissProjectFileNotice}
            aria-label={t("file.dismissNotice")}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {dragActive && !operation ? (
        <div className={s.dropOverlay} role="status" aria-live="polite">
          <UploadCloud size={42} aria-hidden="true" />
          <strong>{t("file.dropTitle")}</strong>
          <span>{t("file.dropInstructions")}</span>
        </div>
      ) : null}

      {operation ? (
        <div className={s.operationBackdrop}>
          <section
            className={s.operationDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="project-file-operation-title"
          >
            <FileArchive size={24} aria-hidden="true" />
            <div className={s.operationCopy}>
              <h2 id="project-file-operation-title">{operationTitle(operation)}</h2>
              <p>{phaseLabel(operation)}</p>
            </div>
            <strong className={s.percent}>{Math.round(operation.fraction * 100)}%</strong>
            <progress
              value={operation.fraction}
              max={1}
              aria-label={t("file.operationProgress")}
            />
            <button
              className={s.cancel}
              type="button"
              onClick={cancelProjectFileOperation}
              disabled={operation.cancelling}
            >
              {operation.cancelling ? t("common.cancelling") : t("common.cancel")}
            </button>
          </section>
        </div>
      ) : null}
    </>
  );
}
