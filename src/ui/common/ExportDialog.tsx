import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { AlertTriangle, Download, X } from "lucide-react";
import {
  exportableStemTracks,
  renderMixdownWav,
  renderStemZip,
  sanitizeExportFilename,
  type AudioExportProgress,
} from "@/audio/render/stems";
import type { WavBitDepth } from "@/audio/render/wavEncoder";
import {
  estimateAutomaticTailSeconds,
  type BounceRangeMode,
  type BounceRangeRequest,
} from "@/audio/render/renderPlan";
import type { NormalizeTargetDb } from "@/audio/render/postProcess";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore } from "@/state/uiStore";
import s from "./ExportDialog.module.css";

interface Props {
  open: boolean;
  onClose: () => void;
}

interface ExportJobState {
  fraction: number;
  phase: AudioExportProgress["phase"];
  detail: string;
  etaSeconds: number | null;
  cancelling: boolean;
}

interface ExportOutcome {
  fileName: string;
  truePeakClips: string[];
}

function asBitDepth(value: string): WavBitDepth {
  if (value === "24") return 24;
  if (value === "32f") return "32f";
  return 16;
}

function asNormalizeTarget(value: string): NormalizeTargetDb {
  if (value === "-1") return -1;
  if (value === "-0.3") return -0.3;
  return "off";
}

function progressDetail(progress: AudioExportProgress): string {
  const track = progress.trackName
    ? `${progress.trackIndex ?? 1}/${progress.trackCount ?? 1} · ${progress.trackName} · `
    : "";
  if (progress.phase === "rendering") return `${track}오디오 렌더링 중`;
  if (progress.phase === "encoding") return `${track}WAV 인코딩 중`;
  return "스템 ZIP 압축 중";
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "계산 중…";
  if (seconds < 1) return "곧 완료";
  if (seconds < 60) return `약 ${Math.ceil(seconds)}초 남음`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.ceil(seconds % 60);
  return `약 ${minutes}분 ${remainder}초 남음`;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

export function ExportDialog({ open, onClose }: Props) {
  const project = useProjectStore((state) => state.project);
  const selectedClipIds = useUiStore((state) => state.selectedClipIds);
  const showToast = useUiStore((state) => state.showToast);
  const loop = useTransportStore((state) => state.loop);
  const [filename, setFilename] = useState(() => sanitizeExportFilename(project.meta.title));
  const [bitDepth, setBitDepth] = useState<WavBitDepth>(16);
  const [sampleRate, setSampleRate] = useState<44_100 | 48_000>(48_000);
  const [numChannels, setNumChannels] = useState<1 | 2>(2);
  const [rangeMode, setRangeMode] = useState<BounceRangeMode>("whole");
  const [tailMode, setTailMode] = useState<"auto" | "manual">("auto");
  const [manualTailSeconds, setManualTailSeconds] = useState(2);
  const [normalize, setNormalize] = useState<NormalizeTargetDb>("off");
  const [dither, setDither] = useState(true);
  const [stems, setStems] = useState(false);
  const [job, setJob] = useState<ExportJobState | null>(null);
  const [outcome, setOutcome] = useState<ExportOutcome | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(false);
  const pendingUrlsRef = useRef(new Set<string>());
  const wasOpenRef = useRef(false);
  const stemCount = exportableStemTracks(project).length;
  const automaticTailSeconds = estimateAutomaticTailSeconds(project);
  const hasLoopRange = loop.endBeat > loop.startBeat;
  const busy = job !== null;

  useEffect(() => {
    const pendingUrls = pendingUrlsRef.current;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      for (const url of pendingUrls) URL.revokeObjectURL(url);
      pendingUrls.clear();
    };
  }, []);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setFilename(sanitizeExportFilename(project.meta.title));
      setOutcome(null);
    }
    wasOpenRef.current = open;
  }, [open, project.meta.title]);

  const cancelExport = useCallback(() => {
    if (!abortRef.current) return;
    setJob((current) => (current ? { ...current, cancelling: true, detail: "취소하는 중" } : null));
    abortRef.current.abort();
  }, []);

  const closeDialog = useCallback(() => {
    abortRef.current?.abort();
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeDialog();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeDialog, open]);

  const downloadBlob = useCallback((blob: Blob, fileName: string): void => {
    const url = URL.createObjectURL(blob);
    pendingUrlsRef.current.add(url);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => {
      if (!pendingUrlsRef.current.delete(url)) return;
      URL.revokeObjectURL(url);
    }, 0);
  }, []);

  const startExport = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;

    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = performance.now();
    setOutcome(null);
    setJob({
      fraction: 0,
      phase: "rendering",
      detail: "렌더 준비 중",
      etaSeconds: null,
      cancelling: false,
    });

    const range: BounceRangeRequest = {
      mode: rangeMode,
      ...(rangeMode === "loop"
        ? { loop: { startBeat: loop.startBeat, endBeat: loop.endBeat } }
        : {}),
      ...(rangeMode === "selection" ? { selectedClipIds: [...selectedClipIds] } : {}),
    };
    const updateProgress = (progress: AudioExportProgress): void => {
      if (!mountedRef.current || controller.signal.aborted) return;
      const elapsedSeconds = (performance.now() - startedAt) / 1000;
      const etaSeconds =
        progress.fraction > 0.015
          ? (elapsedSeconds * (1 - progress.fraction)) / progress.fraction
          : null;
      setJob((current) => ({
        fraction: Math.max(current?.fraction ?? 0, progress.fraction),
        phase: progress.phase,
        detail: progressDetail(progress),
        etaSeconds,
        cancelling: current?.cancelling ?? false,
      }));
    };
    const options = {
      sampleRate,
      numChannels,
      range,
      tailSeconds: tailMode === "auto" ? null : manualTailSeconds,
      bitDepth,
      normalize,
      dither,
      signal: controller.signal,
      onProgress: updateProgress,
    };

    try {
      const baseName = sanitizeExportFilename(filename);
      let blob: Blob;
      let fileName: string;
      let truePeakClips: string[];
      if (stems) {
        const result = await renderStemZip(project, options);
        blob = result.blob;
        fileName = `${baseName}-stems.zip`;
        truePeakClips = result.stems
          .filter((stem) => stem.analysis.truePeakClips)
          .map((stem) => stem.trackName);
      } else {
        const result = await renderMixdownWav(project, options);
        blob = result.blob;
        fileName = `${baseName}.wav`;
        truePeakClips = result.analysis.truePeakClips ? ["마스터"] : [];
      }
      if (controller.signal.aborted) return;
      downloadBlob(blob, fileName);
      if (mountedRef.current) {
        setOutcome({ fileName, truePeakClips });
        showToast(
          truePeakClips.length > 0
            ? "익스포트 완료 · 트루 피크 클리핑을 확인하세요."
            : "익스포트 완료",
          truePeakClips.length > 0 ? "info" : "success",
        );
      }
    } catch (error) {
      if (mountedRef.current) {
        if (isAbortError(error)) showToast("익스포트를 취소했습니다.", "info");
        else {
          console.warn("export failed", error);
          showToast("익스포트에 실패했습니다.", "error");
        }
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (mountedRef.current) setJob(null);
    }
  };

  const onBackdropClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) closeDialog();
  };

  if (!open) return null;

  return (
    <div className={s.backdrop} onMouseDown={onBackdropClick}>
      <section
        className={s.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
        aria-describedby="export-dialog-description"
      >
        <header className={s.header}>
          <div>
            <h2 id="export-dialog-title">오디오 내보내기</h2>
            <p id="export-dialog-description">
              프로젝트 믹스 또는 트랙별 스템을 WAV로 렌더링합니다.
            </p>
          </div>
          <button
            className={s.iconButton}
            type="button"
            onClick={closeDialog}
            aria-label="내보내기 창 닫기"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <form className={s.form} onSubmit={startExport}>
          <fieldset className={s.fields} disabled={busy}>
            <legend className={s.srOnly}>내보내기 설정</legend>

            <label className={`${s.field} ${s.fullWidth}`}>
              <span>파일명</span>
              <input
                autoFocus
                value={filename}
                onChange={(event) => setFilename(event.target.value)}
                placeholder="flowdaw-export"
              />
            </label>

            <label className={s.field}>
              <span>WAV 포맷</span>
              <select
                value={String(bitDepth)}
                onChange={(event) => setBitDepth(asBitDepth(event.target.value))}
              >
                <option value="16">16-bit PCM</option>
                <option value="24">24-bit PCM</option>
                <option value="32f">32-bit Float</option>
              </select>
            </label>

            <label className={s.field}>
              <span>샘플 레이트</span>
              <select
                value={sampleRate}
                onChange={(event) => setSampleRate(Number(event.target.value) as 44_100 | 48_000)}
              >
                <option value={48_000}>48 kHz</option>
                <option value={44_100}>44.1 kHz</option>
              </select>
            </label>

            <label className={s.field}>
              <span>채널</span>
              <select
                value={numChannels}
                onChange={(event) => setNumChannels(Number(event.target.value) as 1 | 2)}
              >
                <option value={2}>스테레오</option>
                <option value={1}>모노</option>
              </select>
            </label>

            <label className={s.field}>
              <span>구간</span>
              <select
                value={rangeMode}
                onChange={(event) => setRangeMode(event.target.value as BounceRangeMode)}
              >
                <option value="whole">전체 프로젝트</option>
                <option value="loop" disabled={!hasLoopRange}>
                  루프 구간
                </option>
                <option value="selection" disabled={selectedClipIds.size === 0}>
                  선택 클립 ({selectedClipIds.size})
                </option>
              </select>
            </label>

            <div className={`${s.field} ${s.tailField}`}>
              <span>테일</span>
              <div className={s.segmented}>
                <button
                  type="button"
                  className={tailMode === "auto" ? s.selected : ""}
                  onClick={() => setTailMode("auto")}
                  aria-pressed={tailMode === "auto"}
                >
                  자동 ({automaticTailSeconds.toFixed(1)}초)
                </button>
                <button
                  type="button"
                  className={tailMode === "manual" ? s.selected : ""}
                  onClick={() => setTailMode("manual")}
                  aria-pressed={tailMode === "manual"}
                >
                  수동
                </button>
              </div>
              {tailMode === "manual" ? (
                <label className={s.inlineNumber}>
                  <span className={s.srOnly}>수동 테일 시간(초)</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.1}
                    value={manualTailSeconds}
                    onChange={(event) =>
                      setManualTailSeconds(
                        Math.max(0, Math.min(10, Number(event.target.value) || 0)),
                      )
                    }
                  />
                  <span>초</span>
                </label>
              ) : null}
            </div>

            <label className={s.field}>
              <span>노멀라이즈</span>
              <select
                value={String(normalize)}
                onChange={(event) => setNormalize(asNormalizeTarget(event.target.value))}
              >
                <option value="off">끄기</option>
                <option value="-1">-1.0 dBFS</option>
                <option value="-0.3">-0.3 dBFS</option>
              </select>
            </label>

            <label className={s.checkField}>
              <input
                type="checkbox"
                checked={dither}
                disabled={bitDepth === "32f"}
                onChange={(event) => setDither(event.target.checked)}
              />
              <span>
                TPDF 디더
                <small>정수 PCM 양자화 노이즈를 줄입니다.</small>
              </span>
            </label>

            <label className={`${s.checkField} ${s.fullWidth}`}>
              <input
                type="checkbox"
                checked={stems}
                disabled={stemCount === 0}
                onChange={(event) => setStems(event.target.checked)}
              />
              <span>
                트랙별 스템 ZIP
                <small>
                  {stemCount > 0
                    ? `${stemCount}개 소스 트랙 · 버스와 마스터 처리를 포함합니다.`
                    : "내보낼 소스 트랙이 없습니다."}
                </small>
              </span>
            </label>
          </fieldset>

          <div className={s.summary}>
            {project.arrangement.lengthBars}마디 · BPM {project.meta.bpm} · 최대 테일 10초
          </div>

          {job ? (
            <div className={s.progressPanel} role="status" aria-live="polite">
              <div className={s.progressHeading}>
                <span>{job.detail}</span>
                <span>{Math.round(job.fraction * 100)}%</span>
              </div>
              <progress value={job.fraction} max={1} aria-label="내보내기 진행률" />
              <div className={s.eta}>{formatEta(job.etaSeconds)}</div>
            </div>
          ) : null}

          {outcome ? (
            <div
              className={outcome.truePeakClips.length > 0 ? s.warning : s.complete}
              role="status"
            >
              {outcome.truePeakClips.length > 0 ? (
                <AlertTriangle size={16} aria-hidden="true" />
              ) : null}
              <span>
                {outcome.fileName} 완료
                {outcome.truePeakClips.length > 0
                  ? ` · 트루 피크 0 dBTP 초과: ${outcome.truePeakClips.join(", ")}`
                  : ""}
              </span>
            </div>
          ) : null}

          <footer className={s.actions}>
            <button type="button" onClick={closeDialog}>
              닫기
            </button>
            {busy ? (
              <button
                className={s.cancelButton}
                type="button"
                onClick={cancelExport}
                disabled={job.cancelling}
              >
                {job.cancelling ? "취소 중…" : "취소"}
              </button>
            ) : (
              <button className={s.primaryButton} type="submit" disabled={stems && stemCount === 0}>
                <Download size={16} aria-hidden="true" />
                {stems ? "스템 ZIP 내보내기" : "WAV 내보내기"}
              </button>
            )}
          </footer>
        </form>
      </section>
    </div>
  );
}
