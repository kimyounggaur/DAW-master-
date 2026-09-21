import { useEffect, useRef, useState } from "react";
import { Play, Pause, Square, Circle, Repeat, Bell, BellOff, Download } from "lucide-react";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore, type SaveState } from "@/state/uiStore";
import { beatsToBarPos } from "@/model/time";
import { engine } from "@/audio/engine";
import { getPositionBeats, seek, subscribePosition } from "@/audio/positionBus";
import { cancelRecording, startAudioRecording, stopRecording } from "@/audio/recording";
import { useRecordingStore } from "@/state/recordingStore";
import { isPerfOverlayEnabled, recordRender } from "@/lib/perf";
import { FileMenu } from "@/ui/common/FileMenu";
import { ProjectShareButton } from "@/ui/common/ProjectShareButton";
import { t } from "@/i18n";
import s from "./TopBar.module.css";

const PERF_ENABLED = isPerfOverlayEnabled();

interface TopBarProps {
  onExport?: () => void;
}

export function TopBar({ onExport }: TopBarProps) {
  if (PERF_ENABLED) recordRender("TopBar");
  const saveState = useUiStore((state) => state.saveState);
  const title = useProjectStore((st) => st.project.meta.title);
  const setTitle = useProjectStore((st) => st.setTitle);
  const bpm = useProjectStore((st) => st.project.meta.bpm);
  const setBpm = useProjectStore((st) => st.setBpm);
  const timeSig = useProjectStore((st) => st.project.meta.timeSig);
  const key = useProjectStore((st) => st.project.meta.key);
  const selectedTrackId = useUiStore((state) => state.selectedTrackId);
  const armedAudioTrackId = useProjectStore((state) => {
    const selected = state.project.tracks.find(
      (track) => track.id === selectedTrackId && track.type === "audio" && track.mixer.armed,
    );
    return (
      selected?.id ??
      state.project.tracks.find((track) => track.type === "audio" && track.mixer.armed)?.id ??
      null
    );
  });
  const hasArmedInstrumentTrack = useProjectStore((state) =>
    state.project.tracks.some((track) => track.type === "instrument" && track.mixer.armed),
  );

  const isPlaying = useTransportStore((st) => st.isPlaying);
  const isRecording = useTransportStore((st) => st.isRecording);
  const loopOn = useTransportStore((st) => st.loop.enabled);
  const metroOn = useTransportStore((st) => st.metronomeOn);
  const play = useTransportStore((st) => st.play);
  const pause = useTransportStore((st) => st.pause);
  const stop = useTransportStore((st) => st.stop);
  const setRecording = useTransportStore((st) => st.setRecording);
  const toggleLoop = useTransportStore((st) => st.toggleLoop);
  const toggleMetro = useTransportStore((st) => st.toggleMetronome);
  const recordingPhase = useRecordingStore((state) => state.phase);
  const recordingCapability = useRecordingStore((state) => state.capability);
  const showToast = useUiStore((state) => state.showToast);

  const positionRef = useRef<HTMLSpanElement | null>(null);
  const [bpmDraft, setBpmDraft] = useState<string>(String(bpm));

  useEffect(() => setBpmDraft(String(bpm)), [bpm]);

  useEffect(
    () =>
      subscribePosition((beat) => {
        const pos = beatsToBarPos(beat, timeSig);
        if (positionRef.current) {
          positionRef.current.textContent = `${pos.bar}.${pos.beat}.${pos.sixteenth}`;
        }
      }),
    [timeSig],
  );

  const onTogglePlay = async () => {
    if (recordingPhase === "requesting" || recordingPhase === "countIn") return;
    if (isPlaying) {
      pause();
      return;
    }
    await engine.init();
    play();
  };

  const onRecord = async () => {
    if (recordingPhase === "finalizing") return;
    const audioSetupActive = recordingPhase === "requesting" || recordingPhase === "countIn";
    const audioCaptureActive = recordingPhase === "recording";
    if (audioSetupActive) {
      await cancelRecording();
      return;
    }
    if (isRecording || audioCaptureActive) {
      try {
        if (audioCaptureActive) await stopRecording();
        else setRecording(false);
      } catch (error) {
        const message = useRecordingStore.getState().error;
        showToast(
          message ?? (error instanceof Error ? error.message : t("recording.unavailable")),
          "error",
        );
      }
      return;
    }

    if (armedAudioTrackId && recordingCapability.supported) {
      try {
        await startAudioRecording({ trackId: armedAudioTrackId });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        const message = useRecordingStore.getState().error;
        showToast(
          message ?? (error instanceof Error ? error.message : t("recording.unavailable")),
          "error",
        );
      }
      return;
    }

    if (hasArmedInstrumentTrack) {
      try {
        await engine.init();
        if (!isPlaying) play();
        setRecording(true);
      } catch (error) {
        showToast(error instanceof Error ? error.message : t("recording.unavailable"), "error");
      }
    }
  };

  const hasRecordTarget =
    hasArmedInstrumentTrack || Boolean(armedAudioTrackId && recordingCapability.supported);
  const audioSessionActive =
    recordingPhase === "requesting" ||
    recordingPhase === "countIn" ||
    recordingPhase === "recording";
  const recordActive = isRecording || audioSessionActive;
  const recordDisabled = recordingPhase === "finalizing" || (!recordActive && !hasRecordTarget);
  const playDisabled = recordingPhase === "requesting" || recordingPhase === "countIn";
  const recordLabel = recordActive
    ? t("transport.recordStop")
    : recordingPhase === "finalizing"
      ? t("recording.finalizing")
      : armedAudioTrackId && !recordingCapability.supported && !hasArmedInstrumentTrack
        ? (recordingCapability.reason ?? t("recording.unavailable"))
        : !hasRecordTarget
          ? t("recording.armTrack")
          : t("transport.record");

  const onStop = () => {
    if (recordingPhase === "requesting" || recordingPhase === "countIn") {
      void cancelRecording();
    } else if (recordingPhase === "recording") {
      void stopRecording();
    }
    stop();
    if (getPositionBeats() !== 0) seek(0);
  };

  return (
    <div className={s.bar}>
      <div className={s.left}>
        <span className={s.logo}>{t("app.name")}</span>
        <FileMenu />
        <input
          className={s.title}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          spellCheck={false}
          aria-label={t("topbar.projectName")}
        />
      </div>

      <div className={s.center}>
        <button
          className={s.btn}
          type="button"
          onClick={onStop}
          title={t("topbar.stopAndRewind")}
          aria-label={t("transport.stop")}
        >
          <Square size={14} aria-hidden="true" />
        </button>
        <button
          className={`${s.btn} ${isPlaying ? s.active : ""}`}
          type="button"
          onClick={onTogglePlay}
          title={t("transport.playPauseTitle")}
          aria-label={isPlaying ? t("transport.pause") : t("transport.play")}
          aria-pressed={isPlaying}
          disabled={playDisabled}
        >
          {isPlaying ? (
            <Pause size={14} aria-hidden="true" />
          ) : (
            <Play size={14} aria-hidden="true" />
          )}
        </button>
        <button
          className={`${s.btn} ${recordActive ? s.primary : ""}`}
          type="button"
          onClick={onRecord}
          title={recordLabel}
          aria-label={recordLabel}
          aria-pressed={recordActive}
          aria-busy={recordingPhase === "requesting" || recordingPhase === "finalizing"}
          disabled={recordDisabled}
        >
          <Circle size={14} fill={recordActive ? "currentColor" : "none"} aria-hidden="true" />
        </button>
        <button
          className={`${s.btn} ${loopOn ? s.active : ""}`}
          type="button"
          onClick={toggleLoop}
          title={t("transport.loop")}
          aria-label={t("transport.loop")}
          aria-pressed={loopOn}
        >
          <Repeat size={14} aria-hidden="true" />
        </button>
        <button
          className={`${s.btn} ${s.optionalControl} ${metroOn ? s.active : ""}`}
          type="button"
          onClick={toggleMetro}
          title={t("transport.metronome")}
          aria-label={t("transport.metronome")}
          aria-pressed={metroOn}
        >
          {metroOn ? (
            <Bell size={14} aria-hidden="true" />
          ) : (
            <BellOff size={14} aria-hidden="true" />
          )}
        </button>

        <div className={s.meta}>
          <span ref={positionRef} className={s.position}>
            1.1.1
          </span>
          <div className={`${s.field} ${s.bpmField}`}>
            <label htmlFor="project-bpm">{t("inspector.bpm")}</label>
            <input
              id="project-bpm"
              type="number"
              min={20}
              max={300}
              value={bpmDraft}
              onChange={(e) => setBpmDraft(e.target.value)}
              onBlur={() => {
                const n = Number(bpmDraft);
                if (Number.isFinite(n) && n > 0) setBpm(n);
                else setBpmDraft(String(bpm));
              }}
            />
          </div>
          <div className={`${s.field} ${s.secondaryField}`}>
            <span>
              {timeSig[0]}/{timeSig[1]}
            </span>
          </div>
          <div className={`${s.field} ${s.secondaryField}`}>
            <span>
              {key.tonic} {key.scale}
            </span>
          </div>
        </div>
      </div>

      <div className={s.right}>
        <span className={s.saveIndicator} role="status" aria-live="polite">
          {saveStateLabel(saveState)}
        </span>
        <ProjectShareButton className={`${s.btn} ${s.share}`} />
        <button
          className={s.btn}
          type="button"
          title={t("export.audio")}
          aria-label={t("export.audio")}
          onClick={onExport}
        >
          <Download size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function saveStateLabel(state: SaveState): string {
  if (state === "saving") return t("save.saving");
  if (state === "saved") return t("save.saved");
  if (state === "error") return t("save.failed");
  return "";
}
