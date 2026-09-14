import { useEffect, useId, useRef, useState } from "react";
import { Headphones, Volume2 } from "lucide-react";
import { setBackgroundAudioPolicy, startAudioFromGesture } from "@/audio/mobileAudioLifecycle";
import { useAudioSessionStore } from "@/state/audioSessionStore";
import s from "./AudioStartOverlay.module.css";

export function AudioStartOverlay() {
  const needsGesture = useAudioSessionStore((state) => state.needsGesture);
  const interrupted = useAudioSessionStore((state) => state.interrupted);
  const backgroundPolicy = useAudioSessionStore((state) => state.backgroundPolicy);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const startButtonRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const silentNoticeId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!needsGesture) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    startButtonRef.current?.focus();
    return () => {
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [needsGesture]);

  if (!needsGesture) return null;

  const start = async (): Promise<void> => {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    setError(null);
    try {
      await startAudioFromGesture();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "오디오를 시작하지 못했습니다.");
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };

  return (
    <div className={s.backdrop}>
      <section
        className={s.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={`${descriptionId} ${silentNoticeId}${error ? ` ${errorId}` : ""}`}
        aria-busy={starting}
      >
        <Headphones className={s.heroIcon} size={34} aria-hidden="true" />
        <h2 id={titleId}>{interrupted ? "오디오가 중단되었습니다" : "오디오 시작"}</h2>
        <p id={descriptionId}>
          {interrupted
            ? "오디오 연결을 복구하려면 아래 버튼을 눌러 주세요."
            : "브라우저 정책에 따라 처음 한 번의 터치가 필요합니다."}
        </p>
        <div id={silentNoticeId} className={s.silentNotice} role="note">
          <Volume2 size={17} aria-hidden="true" />
          iPhone·iPad의 무음 스위치가 켜져 있으면 소리가 들리지 않을 수 있습니다.
        </div>
        <fieldset className={s.preference}>
          <legend>백그라운드 전환 시</legend>
          <label>
            <input
              type="radio"
              name="background-audio-policy"
              value="pause"
              checked={backgroundPolicy === "pause"}
              onChange={() => setBackgroundAudioPolicy("pause")}
            />
            재생 일시정지
          </label>
          <label>
            <input
              type="radio"
              name="background-audio-policy"
              value="continue"
              checked={backgroundPolicy === "continue"}
              onChange={() => setBackgroundAudioPolicy("continue")}
            />
            재생 유지
          </label>
        </fieldset>
        {error ? (
          <p id={errorId} className={s.error} role="alert">
            {error}
          </p>
        ) : null}
        <button
          ref={startButtonRef}
          className={s.startButton}
          type="button"
          onClick={() => void start()}
          disabled={starting}
        >
          {starting ? "시작 중…" : "오디오 시작"}
        </button>
      </section>
    </div>
  );
}
