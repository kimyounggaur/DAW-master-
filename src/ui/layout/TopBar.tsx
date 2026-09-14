import { useEffect, useRef, useState } from "react";
import { Play, Pause, Square, Circle, Repeat, Bell, BellOff, Share2, Download } from "lucide-react";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore, type SaveState } from "@/state/uiStore";
import { beatsToBarPos } from "@/model/time";
import { engine } from "@/audio/engine";
import { getPositionBeats, seek, subscribePosition } from "@/audio/positionBus";
import { isPerfOverlayEnabled, recordRender } from "@/lib/perf";
import { FileMenu } from "@/ui/common/FileMenu";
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

  const isPlaying = useTransportStore((st) => st.isPlaying);
  const isRecording = useTransportStore((st) => st.isRecording);
  const loopOn = useTransportStore((st) => st.loop.enabled);
  const metroOn = useTransportStore((st) => st.metronomeOn);
  const play = useTransportStore((st) => st.play);
  const pause = useTransportStore((st) => st.pause);
  const stop = useTransportStore((st) => st.stop);
  const toggleRecord = useTransportStore((st) => st.toggleRecord);
  const toggleLoop = useTransportStore((st) => st.toggleLoop);
  const toggleMetro = useTransportStore((st) => st.toggleMetronome);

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
    if (isPlaying) {
      pause();
      return;
    }
    await engine.init();
    play();
  };

  const onRecord = async () => {
    await engine.init();
    toggleRecord();
    if (!isPlaying) play();
  };

  const onStop = () => {
    stop();
    if (getPositionBeats() !== 0) seek(0);
  };

  return (
    <div className={s.bar}>
      <div className={s.left}>
        <span className={s.logo}>FlowDAW</span>
        <FileMenu />
        <input
          className={s.title}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          spellCheck={false}
          aria-label="프로젝트 이름"
        />
      </div>

      <div className={s.center}>
        <button
          className={s.btn}
          type="button"
          onClick={onStop}
          title="정지하고 처음으로"
          aria-label="정지"
        >
          <Square size={14} aria-hidden="true" />
        </button>
        <button
          className={`${s.btn} ${isPlaying ? s.active : ""}`}
          type="button"
          onClick={onTogglePlay}
          title="재생/일시정지 (Space)"
          aria-label={isPlaying ? "일시정지" : "재생"}
          aria-pressed={isPlaying}
        >
          {isPlaying ? (
            <Pause size={14} aria-hidden="true" />
          ) : (
            <Play size={14} aria-hidden="true" />
          )}
        </button>
        <button
          className={`${s.btn} ${s.optionalControl} ${isRecording ? s.primary : ""}`}
          type="button"
          onClick={onRecord}
          title="녹음"
          aria-label="녹음"
          aria-pressed={isRecording}
        >
          <Circle size={14} fill={isRecording ? "currentColor" : "none"} aria-hidden="true" />
        </button>
        <button
          className={`${s.btn} ${loopOn ? s.active : ""}`}
          type="button"
          onClick={toggleLoop}
          title="루프"
          aria-label="루프"
          aria-pressed={loopOn}
        >
          <Repeat size={14} aria-hidden="true" />
        </button>
        <button
          className={`${s.btn} ${s.optionalControl} ${metroOn ? s.active : ""}`}
          type="button"
          onClick={toggleMetro}
          title="메트로놈"
          aria-label="메트로놈"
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
            <label htmlFor="project-bpm">BPM</label>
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
        <button className={`${s.btn} ${s.share}`} type="button" title="공유" aria-label="공유">
          <Share2 size={14} aria-hidden="true" />
        </button>
        <button
          className={s.btn}
          type="button"
          title="오디오 내보내기"
          aria-label="오디오 내보내기"
          onClick={onExport}
        >
          <Download size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function saveStateLabel(state: SaveState): string {
  if (state === "saving") return "저장 중…";
  if (state === "saved") return "저장됨";
  if (state === "error") return "저장 실패";
  return "";
}
