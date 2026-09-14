import { FileArchive, UploadCloud, X } from "lucide-react";
import { useProjectFileStore, type ProjectFileOperation } from "@/state/projectFileStore";
import { cancelProjectFileOperation, dismissProjectFileNotice } from "@/storage/projectFileSession";
import s from "./ProjectFileOverlay.module.css";

function operationTitle(operation: ProjectFileOperation): string {
  if (operation.kind === "opening") return "프로젝트 여는 중";
  if (operation.kind === "exporting") return "프로젝트 내보내는 중";
  return "프로젝트 저장 중";
}

function phaseLabel(operation: ProjectFileOperation): string {
  if (operation.cancelling) return "안전하게 취소하는 중…";
  if (operation.phase === "reading") return "오디오 샘플 읽는 중";
  if (operation.phase === "compressing") return "프로젝트 압축 중";
  if (operation.phase === "decompressing") return "프로젝트 검사·압축 해제 중";
  if (operation.phase === "restoring") return "오디오 샘플 복원 중";
  if (operation.phase === "writing") return "파일 쓰는 중";
  return "준비 중";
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
          <button type="button" onClick={dismissProjectFileNotice} aria-label="알림 닫기">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {dragActive && !operation ? (
        <div className={s.dropOverlay} role="status" aria-live="polite">
          <UploadCloud size={42} aria-hidden="true" />
          <strong>.flowdaw 프로젝트 열기</strong>
          <span>창 어디에나 파일을 놓으세요.</span>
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
            <progress value={operation.fraction} max={1} aria-label="프로젝트 파일 작업 진행률" />
            <button
              className={s.cancel}
              type="button"
              onClick={cancelProjectFileOperation}
              disabled={operation.cancelling}
            >
              {operation.cancelling ? "취소 중…" : "취소"}
            </button>
          </section>
        </div>
      ) : null}
    </>
  );
}
