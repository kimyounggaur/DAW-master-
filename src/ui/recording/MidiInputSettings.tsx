import {
  enableComputerKeyboard,
  setMidiChannelFilter,
  setMidiInputDevice,
  setMidiVelocityCurve,
} from "@/audio/midi";
import {
  useMidiStore,
  type MidiAccessStatus,
  type MidiChannelFilter,
  type MidiVelocityCurve,
} from "@/state/midiStore";
import { t } from "@/i18n";
import s from "./MidiInputSettings.module.css";

const CHANNEL_OPTIONS: MidiChannelFilter[] = [
  "all",
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
  13,
  14,
  15,
  16,
];

const VELOCITY_OPTIONS: ReadonlyArray<{
  value: MidiVelocityCurve;
  label: string;
}> = [
  { value: "soft", label: t("midi.velocity.soft") },
  { value: "linear", label: t("midi.velocity.linear") },
  { value: "hard", label: t("midi.velocity.hard") },
];

function statusMessage(
  status: MidiAccessStatus,
  inputCount: number,
  errorMessage: string | null,
): string {
  if (status === "requesting") return t("midi.requestingAccess");
  if (status === "ready" && inputCount === 0) return t("midi.noInputs");
  if (status === "ready") return t("midi.availableInputs", { count: inputCount });
  if (status === "denied" || status === "error") {
    return errorMessage ?? t("midi.connectionFailed");
  }
  return "";
}

export function MidiInputSettings() {
  const capability = useMidiStore((state) => state.capability);
  const accessStatus = useMidiStore((state) => state.accessStatus);
  const inputs = useMidiStore((state) => state.inputs);
  const errorMessage = useMidiStore((state) => state.errorMessage);
  const selectedInputId = useMidiStore((state) => state.selectedInputId);
  const channelFilter = useMidiStore((state) => state.channelFilter);
  const velocityCurve = useMidiStore((state) => state.velocityCurve);
  const computerKeyboardEnabled = useMidiStore((state) => state.computerKeyboardEnabled);
  const midiUnavailable = capability === "unsupported" || accessStatus === "unsupported";
  const deviceControlsDisabled = midiUnavailable || accessStatus !== "ready";
  const message = statusMessage(accessStatus, inputs.length, errorMessage);
  const selectedInputIsMissing =
    selectedInputId !== null && !inputs.some((input) => input.id === selectedInputId);

  return (
    <section className={s.root} aria-labelledby="midi-input-heading">
      <h2 id="midi-input-heading" className={s.heading}>
        {t("midi.heading")}
      </h2>

      {midiUnavailable ? (
        <p className={s.notice} role="status">
          {t("midi.unsupportedNotice")}
        </p>
      ) : message ? (
        <p className={s.status} role="status" aria-live="polite">
          {message}
        </p>
      ) : null}

      <label className={s.field} htmlFor="midi-input-device">
        <span>{t("midi.inputDevice")}</span>
        <select
          id="midi-input-device"
          value={selectedInputId ?? ""}
          disabled={deviceControlsDisabled}
          onChange={(event) => setMidiInputDevice(event.currentTarget.value || null)}
        >
          <option value="">
            {inputs.length === 0 ? t("midi.noConnectedDevice") : t("midi.allInputs")}
          </option>
          {selectedInputIsMissing ? (
            <option value={selectedInputId ?? ""}>{t("midi.missingSelectedDevice")}</option>
          ) : null}
          {inputs.map((input) => (
            <option key={input.id} value={input.id}>
              {input.manufacturer ? `${input.manufacturer} ` : ""}
              {input.name}
              {input.state === "disconnected" ? t("midi.disconnectedSuffix") : ""}
            </option>
          ))}
        </select>
      </label>

      <label className={s.field} htmlFor="midi-channel-filter">
        <span>{t("midi.channelFilter")}</span>
        <select
          id="midi-channel-filter"
          value={String(channelFilter)}
          disabled={deviceControlsDisabled}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setMidiChannelFilter(value === "all" ? "all" : Number(value));
          }}
        >
          {CHANNEL_OPTIONS.map((channel) => (
            <option key={channel} value={channel}>
              {channel === "all" ? t("midi.allChannels") : t("midi.channel", { channel })}
            </option>
          ))}
        </select>
      </label>

      <fieldset className={s.curves} disabled={deviceControlsDisabled}>
        <legend>{t("midi.velocityCurve")}</legend>
        <div className={s.curveOptions}>
          {VELOCITY_OPTIONS.map((option) => (
            <label key={option.value} className={s.radio}>
              <input
                type="radio"
                name="midi-velocity-curve"
                value={option.value}
                checked={velocityCurve === option.value}
                onChange={() => setMidiVelocityCurve(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <label className={s.keyboardToggle}>
        <input
          type="checkbox"
          checked={computerKeyboardEnabled}
          onChange={(event) => enableComputerKeyboard(event.currentTarget.checked)}
        />
        <span>{t("midi.computerKeyboard")}</span>
      </label>
      <p className={s.keyboardHelp}>{t("midi.computerKeyboardHelp")}</p>
    </section>
  );
}
