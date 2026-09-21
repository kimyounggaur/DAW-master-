import { useEffect, useId, useRef, useState } from "react";
import { Headphones, Volume2 } from "lucide-react";
import { setBackgroundAudioPolicy, startAudioFromGesture } from "@/audio/mobileAudioLifecycle";
import { useAudioSessionStore } from "@/state/audioSessionStore";
import { t } from "@/i18n";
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
      setError(cause instanceof Error ? cause.message : t("audio.startFailed"));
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
        <h2 id={titleId}>
          {interrupted ? t("audio.interruptedTitle") : t("audio.startTitle")}
        </h2>
        <p id={descriptionId}>
          {interrupted
            ? t("audio.restoreInstructions")
            : t("audio.gestureInstructions")}
        </p>
        <div id={silentNoticeId} className={s.silentNotice} role="note">
          <Volume2 size={17} aria-hidden="true" />
          {t("audio.silentSwitchNotice")}
        </div>
        <fieldset className={s.preference}>
          <legend>{t("audio.backgroundBehavior")}</legend>
          <label>
            <input
              type="radio"
              name="background-audio-policy"
              value="pause"
              checked={backgroundPolicy === "pause"}
              onChange={() => setBackgroundAudioPolicy("pause")}
            />
            {t("audio.pauseInBackground")}
          </label>
          <label>
            <input
              type="radio"
              name="background-audio-policy"
              value="continue"
              checked={backgroundPolicy === "continue"}
              onChange={() => setBackgroundAudioPolicy("continue")}
            />
            {t("audio.continueInBackground")}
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
          {starting ? t("audio.starting") : t("audio.startTitle")}
        </button>
      </section>
    </div>
  );
}
