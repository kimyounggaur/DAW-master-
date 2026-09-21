import { useRecordingStore } from "@/state/recordingStore";
import { t } from "@/i18n";
import s from "./RecordingSettings.module.css";

const PHASE_LABEL = {
  idle: t("recording.phase.idle"),
  requesting: t("recording.phase.requesting"),
  countIn: t("recording.phase.countIn"),
  recording: t("recording.phase.recording"),
  finalizing: t("recording.finalizing"),
  error: t("recording.phase.error"),
} as const;

export function RecordingSettings() {
  const phase = useRecordingStore((state) => state.phase);
  const capability = useRecordingStore((state) => state.capability);
  const preferences = useRecordingStore((state) => state.preferences);
  const error = useRecordingStore((state) => state.error);
  const discardedReason = useRecordingStore((state) => state.discardedReason);
  const refreshCapability = useRecordingStore((state) => state.refreshCapability);
  const setMonitoring = useRecordingStore((state) => state.setMonitoring);
  const setManualLatencyMs = useRecordingStore((state) => state.setManualLatencyMs);
  const setCountInBars = useRecordingStore((state) => state.setCountInBars);
  const setForceMetronome = useRecordingStore((state) => state.setForceMetronome);
  const busy = phase !== "idle" && phase !== "error";

  return (
    <section className={s.root} aria-labelledby="recording-settings-title">
      <header className={s.header}>
        <div>
          <h3 id="recording-settings-title">{t("recording.settings")}</h3>
          <p className={s.status} role="status" aria-live="polite">
            {PHASE_LABEL[phase]}
          </p>
        </div>
        {!capability.supported ? (
          <button type="button" className={s.retry} onClick={refreshCapability}>
            {t("recording.retryCapability")}
          </button>
        ) : null}
      </header>

      {!capability.supported ? (
        <p className={s.disabledReason} role="note">
          {t("recording.disabledReason", {
            reason: capability.reason ?? t("recording.environmentUnsupported"),
          })}
        </p>
      ) : null}
      {error ? (
        <p className={s.error} role="alert">
          {error}
        </p>
      ) : null}
      {discardedReason ? <p className={s.notice}>{discardedReason}</p> : null}

      <fieldset className={s.group} disabled={!capability.supported}>
        <legend>{t("recording.input")}</legend>
        <label className={s.toggle}>
          <input
            type="checkbox"
            checked={preferences.monitoring}
            onChange={(event) => setMonitoring(event.target.checked)}
          />
          {t("recording.monitoring")}
        </label>
        <p className={s.hint}>{t("recording.monitoringWarning")}</p>
        <label className={s.field}>
          <span>{t("recording.manualLatency")}</span>
          <span className={s.numberField}>
            <input
              type="number"
              min={-1_000}
              max={1_000}
              step={1}
              value={preferences.manualLatencyMs}
              disabled={busy}
              onChange={(event) => setManualLatencyMs(Number(event.target.value))}
              aria-describedby="recording-latency-hint"
            />
            {t("recording.manualLatencyUnit")}
          </span>
        </label>
        <p id="recording-latency-hint" className={s.hint}>
          {t("recording.latencyHint")}
        </p>
      </fieldset>

      <fieldset className={s.group} disabled={busy || !capability.supported}>
        <legend>{t("recording.countIn")}</legend>
        <div className={s.radioRow}>
          <label>
            <input
              type="radio"
              name="recording-count-in-bars"
              checked={preferences.countInBars === 1}
              onChange={() => setCountInBars(1)}
            />
            {t("recording.oneBar")}
          </label>
          <label>
            <input
              type="radio"
              name="recording-count-in-bars"
              checked={preferences.countInBars === 2}
              onChange={() => setCountInBars(2)}
            />
            {t("recording.twoBars")}
          </label>
        </div>
        <label className={s.toggle}>
          <input
            type="checkbox"
            checked={preferences.forceMetronome}
            onChange={(event) => setForceMetronome(event.target.checked)}
          />
          {t("recording.forceMetronome")}
        </label>
      </fieldset>
    </section>
  );
}
