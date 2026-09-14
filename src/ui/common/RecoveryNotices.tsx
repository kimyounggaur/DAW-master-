import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { AlertTriangle, FolderOpen, HardDrive, RotateCcw, X } from "lucide-react";
import { migrateWithReport } from "@/model/migrations";
import { sampleReferenceSignature } from "@/storage/missingSamples";
import {
  estimateStoragePressure,
  type StoragePressure,
} from "@/storage/storageHealth";
import { useMissingSamplesStore } from "@/state/missingSamplesStore";
import { useProjectStore } from "@/state/projectStore";
import { useRecoveryNoticeStore } from "@/state/recoveryNoticeStore";
import s from "./RecoveryNotices.module.css";

export function useStoragePressure(): StoragePressure | null {
  const [pressure, setPressure] = useState<StoragePressure | null>(null);
  useEffect(() => {
    let active = true;
    void estimateStoragePressure().then((result) => {
      if (active) setPressure(result);
    });
    return () => {
      active = false;
    };
  }, []);
  return pressure;
}

export function SampleRecoveryBanner() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const projectSampleRevision = useProjectStore(
    (state) => `${state.projectLoadRevision}:${sampleReferenceSignature(state.project)}`,
  );
  const missingSampleIds = useMissingSamplesStore((state) => state.missingSampleIds);
  const checking = useMissingSamplesStore((state) => state.checking);
  const linking = useMissingSamplesStore((state) => state.linking);
  const mismatch = useMissingSamplesStore((state) => state.pendingMismatch);
  const error = useMissingSamplesStore((state) => state.error);
  const scanProject = useMissingSamplesStore((state) => state.scanProject);
  const relinkFiles = useMissingSamplesStore((state) => state.relinkFiles);
  const setMismatchTarget = useMissingSamplesStore((state) => state.setMismatchTarget);
  const confirmManualRelink = useMissingSamplesStore(
    (state) => state.confirmManualRelink,
  );
  const dismissMismatch = useMissingSamplesStore((state) => state.dismissMismatch);
  const missingIds = [...missingSampleIds];

  useEffect(() => {
    void scanProject(useProjectStore.getState().project);
  }, [projectSampleRevision, scanProject]);

  if (missingIds.length === 0 && !mismatch && !error) return null;

  const onFilesSelected = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    void relinkFiles(files);
  };

  return (
    <section className={s.notice} role="alert" aria-label="누락된 샘플">
      <div className={s.noticeLine}>
        <AlertTriangle className={s.warningIcon} aria-hidden="true" />
        <button
          type="button"
          className={s.linkButton}
          onClick={() => inputRef.current?.click()}
          disabled={checking || linking}
        >
          누락된 샘플 {missingIds.length}개 — 찾아보기
        </button>
        {checking ? <span className={s.detail}>확인 중…</span> : null}
        {linking ? <span className={s.detail}>연결 중…</span> : null}
        <input
          ref={inputRef}
          className={s.hiddenInput}
          type="file"
          accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aac"
          multiple
          onChange={onFilesSelected}
        />
      </div>

      {mismatch ? (
        <div className={s.mismatch} role="alertdialog" aria-label="샘플 해시 불일치">
          <FolderOpen size={16} aria-hidden="true" />
          <div className={s.mismatchCopy}>
            <strong>선택한 파일의 SHA-256이 일치하지 않습니다.</strong>
            <span>
              {mismatch.file.name} · {mismatch.actualSampleId.slice(0, 12)}…
            </span>
          </div>
          <label className={s.targetLabel}>
            교체할 참조
            <select
              value={mismatch.expectedSampleId}
              onChange={(event) => setMismatchTarget(event.currentTarget.value)}
              disabled={linking}
            >
              {missingIds.map((sampleId) => (
                <option key={sampleId} value={sampleId}>
                  {sampleId.slice(0, 12)}…
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={s.primaryButton}
            onClick={() => void confirmManualRelink()}
            disabled={linking}
          >
            수동 연결
          </button>
          <button
            type="button"
            className={s.iconButton}
            onClick={dismissMismatch}
            aria-label="해시 불일치 닫기"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {error ? <div className={s.error}>{error}</div> : null}
    </section>
  );
}

export function MigrationRecoveryNotice() {
  const issues = useRecoveryNoticeStore((state) => state.migrationIssues);
  const dismiss = useRecoveryNoticeStore((state) => state.dismissMigrationIssues);
  if (issues.length === 0) return null;

  return (
    <section className={s.notice} role="status" aria-label="프로젝트 복구 내역">
      <div className={s.noticeLine}>
        <AlertTriangle className={s.warningIcon} aria-hidden="true" />
        <strong>프로젝트 복구 중 유실된 항목 {issues.length}개</strong>
        <button
          type="button"
          className={s.iconButton}
          onClick={dismiss}
          aria-label="복구 내역 닫기"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      <ul className={s.issueList}>
        {issues.map((issue, index) => (
          <li key={`${issue.path}:${index}`}>
            <code>{issue.path}</code>
            <span>{issue.message}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RecoveryCandidateNotice() {
  const candidate = useRecoveryNoticeStore((state) => state.recoveryCandidate);
  const dismiss = useRecoveryNoticeStore((state) => state.dismissRecoveryCandidate);
  const setMigrationIssues = useRecoveryNoticeStore(
    (state) => state.setMigrationIssues,
  );
  if (!candidate) return null;

  const restore = (): void => {
    const migration = migrateWithReport(candidate.project);
    useProjectStore.getState().loadProject(migration.project);
    setMigrationIssues(migration.issues);
    dismiss();
  };

  return (
    <section className={s.notice} role="alert" aria-label="자동 복구">
      <div className={s.noticeLine}>
        <RotateCcw className={s.recoveryIcon} aria-hidden="true" />
        <div className={s.grow}>
          <strong>마지막 세션이 비정상 종료되었습니다. 복구하시겠습니까?</strong>
          <span className={s.detail}>
            {new Date(candidate.snapshotAt).toLocaleString("ko-KR")} 리비전
          </span>
        </div>
        <button type="button" className={s.primaryButton} onClick={restore}>
          복구
        </button>
        <button type="button" className={s.secondaryButton} onClick={dismiss}>
          무시
        </button>
      </div>
    </section>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function StoragePressureWarning() {
  const pressure = useStoragePressure();
  const [dismissed, setDismissed] = useState(false);
  if (!pressure?.overThreshold || dismissed) return null;

  return (
    <section className={s.notice} role="status" aria-label="저장소 용량 경고">
      <div className={s.noticeLine}>
        <HardDrive className={s.warningIcon} aria-hidden="true" />
        <div className={s.grow}>
          <strong>저장소 사용량이 80%를 초과했습니다.</strong>
          <span className={s.detail}>
            {formatBytes(pressure.usageBytes ?? 0)} / {formatBytes(pressure.quotaBytes ?? 0)}
          </span>
        </div>
        <button
          type="button"
          className={s.iconButton}
          onClick={() => setDismissed(true)}
          aria-label="저장소 경고 닫기"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** Mount once near App root; individual notices subscribe only to their own state. */
export function RecoveryNotices() {
  return (
    <div className={s.stack} aria-live="polite">
      <RecoveryCandidateNotice />
      <MigrationRecoveryNotice />
      <SampleRecoveryBanner />
      <StoragePressureWarning />
    </div>
  );
}
