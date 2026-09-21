import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent } from "react";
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
import { t } from "@/i18n";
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
  if (progress.phase === "rendering") return t("export.renderingTrack", { track });
  if (progress.phase === "encoding") return t("export.encodingTrack", { track });
  return t("export.compressingStems");
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return t("export.etaCalculating");
  if (seconds < 1) return t("export.etaSoon");
  if (seconds < 60) return t("export.etaSeconds", { seconds: Math.ceil(seconds) });
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.ceil(seconds % 60);
  return t("export.etaMinutes", { minutes, seconds: remainder });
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
    setJob((current) =>
      current ? { ...current, cancelling: true, detail: t("export.cancelling") } : null,
    );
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
      detail: t("export.preparingRender"),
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
        truePeakClips = result.analysis.truePeakClips ? [t("export.master")] : [];
      }
      if (controller.signal.aborted) return;
      downloadBlob(blob, fileName);
      if (mountedRef.current) {
        setOutcome({ fileName, truePeakClips });
        showToast(
          truePeakClips.length > 0 ? t("export.completedWithClipping") : t("export.completed"),
          truePeakClips.length > 0 ? "info" : "success",
        );
      }
    } catch (error) {
      if (mountedRef.current) {
        if (isAbortError(error)) showToast(t("export.cancelled"), "info");
        else {
          console.warn("export failed", error);
          showToast(t("export.failed"), "error");
        }
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (mountedRef.current) setJob(null);
    }
  };

  const onBackdropPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget) closeDialog();
  };

  if (!open) return null;

  return (
    <div className={s.backdrop} onPointerDown={onBackdropPointerDown}>
      <section
        className={s.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
        aria-describedby="export-dialog-description"
      >
        <header className={s.header}>
          <div>
            <h2 id="export-dialog-title">{t("export.audio")}</h2>
            <p id="export-dialog-description">{t("export.description")}</p>
          </div>
          <button
            className={s.iconButton}
            type="button"
            onClick={closeDialog}
            aria-label={t("export.closeDialog")}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <form className={s.form} onSubmit={startExport}>
          <fieldset className={s.fields} disabled={busy}>
            <legend className={s.srOnly}>{t("export.settings")}</legend>

            <label className={`${s.field} ${s.fullWidth}`}>
              <span>{t("export.fileName")}</span>
              <input
                autoFocus
                value={filename}
                onChange={(event) => setFilename(event.target.value)}
                placeholder={t("export.fileNamePlaceholder")}
              />
            </label>

            <label className={s.field}>
              <span>{t("export.wavFormat")}</span>
              <select
                value={String(bitDepth)}
                onChange={(event) => setBitDepth(asBitDepth(event.target.value))}
              >
                <option value="16">{t("export.format16Bit")}</option>
                <option value="24">{t("export.format24Bit")}</option>
                <option value="32f">{t("export.format32Float")}</option>
              </select>
            </label>

            <label className={s.field}>
              <span>{t("export.sampleRate")}</span>
              <select
                value={sampleRate}
                onChange={(event) => setSampleRate(Number(event.target.value) as 44_100 | 48_000)}
              >
                <option value={48_000}>{t("export.sampleRate48")}</option>
                <option value={44_100}>{t("export.sampleRate441")}</option>
              </select>
            </label>

            <label className={s.field}>
              <span>{t("export.channels")}</span>
              <select
                value={numChannels}
                onChange={(event) => setNumChannels(Number(event.target.value) as 1 | 2)}
              >
                <option value={2}>{t("export.stereo")}</option>
                <option value={1}>{t("export.mono")}</option>
              </select>
            </label>

            <label className={s.field}>
              <span>{t("export.range")}</span>
              <select
                value={rangeMode}
                onChange={(event) => setRangeMode(event.target.value as BounceRangeMode)}
              >
                <option value="whole">{t("export.wholeProject")}</option>
                <option value="loop" disabled={!hasLoopRange}>
                  {t("export.loopRange")}
                </option>
                <option value="selection" disabled={selectedClipIds.size === 0}>
                  {t("export.selectedClips", { count: selectedClipIds.size })}
                </option>
              </select>
            </label>

            <div className={`${s.field} ${s.tailField}`}>
              <span>{t("export.tail")}</span>
              <div className={s.segmented}>
                <button
                  type="button"
                  className={tailMode === "auto" ? s.selected : ""}
                  onClick={() => setTailMode("auto")}
                  aria-pressed={tailMode === "auto"}
                >
                  {t("export.automaticTail", { seconds: automaticTailSeconds.toFixed(1) })}
                </button>
                <button
                  type="button"
                  className={tailMode === "manual" ? s.selected : ""}
                  onClick={() => setTailMode("manual")}
                  aria-pressed={tailMode === "manual"}
                >
                  {t("export.manualTail")}
                </button>
              </div>
              {tailMode === "manual" ? (
                <label className={s.inlineNumber}>
                  <span className={s.srOnly}>{t("export.manualTailSeconds")}</span>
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
                  <span>{t("export.seconds")}</span>
                </label>
              ) : null}
            </div>

            <label className={s.field}>
              <span>{t("export.normalize")}</span>
              <select
                value={String(normalize)}
                onChange={(event) => setNormalize(asNormalizeTarget(event.target.value))}
              >
                <option value="off">{t("export.normalizeOff")}</option>
                <option value="-1">{t("export.normalizeMinusOne")}</option>
                <option value="-0.3">{t("export.normalizeMinusPointThree")}</option>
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
                {t("export.dither")}
                <small>{t("export.ditherDescription")}</small>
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
                {t("export.stems")}
                <small>
                  {stemCount > 0
                    ? t("export.stemCountDescription", { count: stemCount })
                    : t("export.noStemTracks")}
                </small>
              </span>
            </label>
          </fieldset>

          <div className={s.summary}>
            {t("export.projectSummary", {
              bars: project.arrangement.lengthBars,
              bpm: project.meta.bpm,
            })}
          </div>

          {job ? (
            <div className={s.progressPanel} role="status" aria-live="polite">
              <div className={s.progressHeading}>
                <span>{job.detail}</span>
                <span>{Math.round(job.fraction * 100)}%</span>
              </div>
              <progress value={job.fraction} max={1} aria-label={t("export.progress")} />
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
                {t("export.fileComplete", { fileName: outcome.fileName })}
                {outcome.truePeakClips.length > 0
                  ? t("export.truePeakExceeded", { tracks: outcome.truePeakClips.join(", ") })
                  : ""}
              </span>
            </div>
          ) : null}

          <footer className={s.actions}>
            <button type="button" onClick={closeDialog}>
              {t("common.close")}
            </button>
            {busy ? (
              <button
                className={s.cancelButton}
                type="button"
                onClick={cancelExport}
                disabled={job.cancelling}
              >
                {job.cancelling ? t("common.cancelling") : t("common.cancel")}
              </button>
            ) : (
              <button className={s.primaryButton} type="submit" disabled={stems && stemCount === 0}>
                <Download size={16} aria-hidden="true" />
                {stems ? t("export.stemAction") : t("export.wavAction")}
              </button>
            )}
          </footer>
        </form>
      </section>
    </div>
  );
}
