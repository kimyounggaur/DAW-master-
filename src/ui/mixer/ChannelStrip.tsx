import { memo, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import type { Send, Track } from "@/model/track";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { useRecordingStore } from "@/state/recordingStore";
import { Meter } from "@/ui/common/Meter";
import { createDoubleTapDetector } from "@/ui/common/pointerGestures";
import { DEVICE_LABELS } from "@/audio/devices/registry";
import { t } from "@/i18n";
import s from "./Mixer.module.css";

interface Props {
  track: Track;
  routingTargets: readonly Track[];
}

interface SendControlProps {
  send: Send;
  sourceTrack: Track;
  routingTargets: readonly Track[];
  sendIndex: number;
}

const FADER_MIN_DB = -60;
const FADER_MAX_DB = 6;
const FADER_HEIGHT = 168;

function clampFaderDb(db: number): number {
  return Math.max(FADER_MIN_DB, Math.min(FADER_MAX_DB, db));
}

function dbToY(db: number, height: number): number {
  const norm = 1 - (db - FADER_MIN_DB) / (FADER_MAX_DB - FADER_MIN_DB);
  return Math.max(0, Math.min(height, norm * height));
}

function yToDb(y: number, height: number): number {
  const norm = 1 - y / height;
  return FADER_MIN_DB + norm * (FADER_MAX_DB - FADER_MIN_DB);
}

function formatDb(db: number): string {
  return db > FADER_MIN_DB ? `${db.toFixed(1)} dB` : "-∞";
}

function SendControl({ send, sourceTrack, routingTargets, sendIndex }: SendControlProps) {
  const updateSend = useProjectStore((state) => state.updateSend);
  const removeSend = useProjectStore((state) => state.removeSend);
  const removeAutomationForManualControl = useProjectStore(
    (state) => state.removeAutomationForManualControl,
  );
  const automationTarget = {
    kind: "trackSend" as const,
    trackId: sourceTrack.id,
    sendIndex,
  };
  const targetExists = routingTargets.some((target) => target.id === send.targetTrackId);
  const controlLabel = t("mixer.sendControl", { track: sourceTrack.name });
  const automated = useProjectStore((state) =>
    state.project.automation.some(
      (lane) =>
        lane.points.length > 0 &&
        lane.target.kind === "trackSend" &&
        lane.target.trackId === sourceTrack.id &&
        lane.target.sendIndex === sendIndex,
    ),
  );

  return (
    <div className={s.send} aria-label={controlLabel}>
      <div className={s.sendTopRow}>
        <select
          className={s.sendTarget}
          aria-label={t("mixer.sendTarget", { control: controlLabel })}
          value={send.targetTrackId}
          onChange={(event) =>
            updateSend(sourceTrack.id, send.targetTrackId, {
              targetTrackId: event.target.value,
            })
          }
          onClick={(event) => event.stopPropagation()}
        >
          {!targetExists ? <option value={send.targetTrackId}>{t("mixer.noTarget")}</option> : null}
          {routingTargets.map((target) => (
            <option key={target.id} value={target.id}>
              {target.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={s.sendPosition}
          aria-label={`${controlLabel} ${send.preFader ? t("mixer.preFader") : t("mixer.postFader")}`}
          aria-pressed={send.preFader}
          title={send.preFader ? t("mixer.preFaderTitle") : t("mixer.postFaderTitle")}
          onClick={(event) => {
            event.stopPropagation();
            updateSend(sourceTrack.id, send.targetTrackId, {
              preFader: !send.preFader,
            });
          }}
        >
          {send.preFader ? t("mixer.preShort") : t("mixer.postShort")}
        </button>
        <button
          type="button"
          className={s.removeSend}
          aria-label={t("mixer.removeSend", { control: controlLabel })}
          title={t("mixer.removeSendTitle")}
          onClick={(event) => {
            event.stopPropagation();
            removeSend(sourceTrack.id, send.targetTrackId);
          }}
        >
          ×
        </button>
      </div>
      <div className={s.sendLevelRow}>
        {automated && (
          <button
            type="button"
            className={s.automated}
            aria-label={t("automation.removalConfirm", { target: controlLabel })}
            onClick={(event) => {
              event.stopPropagation();
              removeAutomationForManualControl(automationTarget);
            }}
          >
            {t("automation.badge")}
          </button>
        )}
        <input
          className={s.sendLevel}
          type="range"
          min={FADER_MIN_DB}
          max={FADER_MAX_DB}
          step={0.5}
          value={send.amountDb}
          disabled={automated}
          aria-label={t("mixer.sendLevel", { control: controlLabel })}
          aria-valuetext={
            send.amountDb > FADER_MIN_DB
              ? t("mixer.decibelValue", { value: send.amountDb.toFixed(1) })
              : t("mixer.muteLevel")
          }
          onChange={(event) =>
            updateSend(sourceTrack.id, send.targetTrackId, {
              amountDb: Number(event.target.value),
            })
          }
          onClick={(event) => event.stopPropagation()}
        />
        <output className={s.sendValue}>{formatDb(send.amountDb)}</output>
      </div>
    </div>
  );
}

function ChannelStripComponent({ track, routingTargets }: Props) {
  const isSelected = useUiStore((state) => state.selectedTrackId === track.id);
  const selectTrack = useUiStore((state) => state.selectTrack);
  const updateMixer = useProjectStore((state) => state.updateTrackMixer);
  const removeAutomationForManualControl = useProjectStore(
    (state) => state.removeAutomationForManualControl,
  );
  const addSend = useProjectStore((state) => state.addSend);
  const upsertDevice = useProjectStore((state) => state.upsertDevice);
  const recordingPhase = useRecordingStore((state) => state.phase);
  const armLocked = recordingPhase !== "idle" && recordingPhase !== "error";
  const faderRef = useRef<HTMLDivElement | null>(null);
  const activeFaderPointerRef = useRef<{
    id: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const faderDoubleTapRef = useRef(createDoubleTapDetector());

  const isMaster = track.type === "master";
  const sendTargets = routingTargets.filter((target) => target.id !== track.id);
  const usedTargetIds = new Set(track.mixer.sends.map((send) => send.targetTrackId));
  const nextSendTarget = sendTargets.find((target) => !usedTargetIds.has(target.id));
  const volumeAutomated = useProjectStore((state) =>
    state.project.automation.some(
      (lane) =>
        lane.points.length > 0 &&
        lane.target.kind === "trackVolume" &&
        lane.target.trackId === track.id,
    ),
  );
  const panAutomated = useProjectStore((state) =>
    state.project.automation.some(
      (lane) =>
        lane.points.length > 0 &&
        lane.target.kind === "trackPan" &&
        lane.target.trackId === track.id,
    ),
  );
  const volumeTarget = { kind: "trackVolume" as const, trackId: track.id };
  const panTarget = { kind: "trackPan" as const, trackId: track.id };

  const updateFaderFromClientY = (clientY: number): void => {
    if (volumeAutomated) return;
    const trackElement = faderRef.current;
    if (!trackElement) return;
    const rect = trackElement.getBoundingClientRect();
    const db = yToDb(clientY - rect.top, rect.height);
    updateMixer(track.id, { volumeDb: clampFaderDb(db) });
  };

  const onFaderPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (volumeAutomated) return;
    event.preventDefault();
    event.stopPropagation();
    activeFaderPointerRef.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      activeFaderPointerRef.current = null;
      return;
    }
    updateFaderFromClientY(event.clientY);
  };

  const onFaderPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const pointer = activeFaderPointerRef.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    event.preventDefault();
    if (Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) > 6) {
      pointer.moved = true;
      faderDoubleTapRef.current.reset();
    }
    updateFaderFromClientY(event.clientY);
  };

  const stopFaderDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const pointer = activeFaderPointerRef.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    activeFaderPointerRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (
      event.type === "pointerup" &&
      event.pointerType === "touch" &&
      !pointer.moved &&
      faderDoubleTapRef.current.push({ x: event.clientX, y: event.clientY, time: event.timeStamp })
    ) {
      updateMixer(track.id, { volumeDb: 0 });
    }
  };

  const onFaderKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (volumeAutomated) return;
    let nextDb: number | null = null;
    if (event.key === "ArrowUp" || event.key === "ArrowRight") {
      nextDb = track.mixer.volumeDb + (event.shiftKey ? 3 : 1);
    } else if (event.key === "ArrowDown" || event.key === "ArrowLeft") {
      nextDb = track.mixer.volumeDb - (event.shiftKey ? 3 : 1);
    } else if (event.key === "Home") {
      nextDb = FADER_MIN_DB;
    } else if (event.key === "End") {
      nextDb = FADER_MAX_DB;
    }
    if (nextDb === null) return;
    event.preventDefault();
    event.stopPropagation();
    updateMixer(track.id, { volumeDb: clampFaderDb(nextDb) });
  };

  return (
    <section
      className={`${s.strip} ${isMaster ? s.master : ""} ${isSelected ? s.selected : ""}`}
      aria-label={t("mixer.channel", { track: track.name })}
      onClick={() => selectTrack(track.id)}
    >
      <div className={s.colorBand} style={{ background: track.color }} />
      <div className={s.name} title={track.name}>
        {track.name}
      </div>
      <div className={s.inserts} aria-label={t("mixer.inserts", { track: track.name })}>
        {track.devices.slice(0, 4).map((device) => (
          <div
            key={device.id}
            className={s.insertSlot}
            title={DEVICE_LABELS[device.kind] ?? device.kind}
          >
            {DEVICE_LABELS[device.kind] ?? device.kind}
          </div>
        ))}
        {Array.from({ length: Math.max(0, 4 - track.devices.length) }).map((_, index) => (
          <button
            type="button"
            key={`empty-${index}`}
            className={`${s.insertSlot} ${s.empty}`}
            aria-label={t("mixer.addEqInsert", { track: track.name })}
            onClick={(event) => {
              event.stopPropagation();
              upsertDevice(track.id, "eq3");
            }}
          >
            +
          </button>
        ))}
      </div>

      {!isMaster ? (
        <div className={s.sends} aria-label={t("mixer.sends", { track: track.name })}>
          <div className={s.sectionTitle}>{t("mixer.sendsHeading")}</div>
          {track.mixer.sends.map((send, sendIndex) => (
            <SendControl
              key={send.targetTrackId}
              send={send}
              sourceTrack={track}
              routingTargets={sendTargets}
              sendIndex={sendIndex}
            />
          ))}
          <button
            type="button"
            className={s.addSend}
            disabled={!nextSendTarget}
            aria-label={
              nextSendTarget
                ? t("mixer.addSend", { track: track.name, target: nextSendTarget.name })
                : t("mixer.noAvailableSend", { track: track.name })
            }
            title={
              nextSendTarget ? t("mixer.sendTo", { target: nextSendTarget.name }) : t("mixer.noBus")
            }
            onClick={(event) => {
              event.stopPropagation();
              if (nextSendTarget) addSend(track.id, nextSendTarget.id);
            }}
          >
            {t("mixer.addSendButton")}
          </button>
        </div>
      ) : (
        <div className={s.masterSafety}>
          <div className={s.sectionTitle}>{t("mixer.outputSafety")}</div>
          <button
            type="button"
            className={`${s.softClipper} ${track.mixer.softClipperBypass ? s.bypassed : ""}`}
            aria-label={t("mixer.softClipperState", {
              state: track.mixer.softClipperBypass ? t("common.off") : t("common.on"),
            })}
            aria-pressed={track.mixer.softClipperBypass ?? false}
            onClick={(event) => {
              event.stopPropagation();
              updateMixer(track.id, {
                softClipperBypass: !(track.mixer.softClipperBypass ?? false),
              });
            }}
          >
            {track.mixer.softClipperBypass ? t("mixer.softClipOff") : t("mixer.softClipOn")}
          </button>
        </div>
      )}

      <label className={s.panLabel}>
        {t("mixer.pan")}
        {panAutomated && (
          <button
            type="button"
            className={s.automated}
            aria-label={t("automation.removalConfirm", {
              target: t("mixer.panControl", { track: track.name }),
            })}
            onClick={(event) => {
              event.stopPropagation();
              removeAutomationForManualControl(panTarget);
            }}
          >
            {t("automation.badge")}
          </button>
        )}
        <input
          className={s.pan}
          type="range"
          min={-1}
          max={1}
          step={0.01}
          value={track.mixer.pan}
          disabled={panAutomated}
          aria-label={t("mixer.panControl", { track: track.name })}
          aria-valuetext={
            track.mixer.pan === 0
              ? t("mixer.panCenter")
              : track.mixer.pan < 0
                ? t("mixer.panLeft", {
                    value: Math.round(Math.abs(track.mixer.pan) * 100),
                  })
                : t("mixer.panRight", { value: Math.round(track.mixer.pan * 100) })
          }
          onChange={(event) => updateMixer(track.id, { pan: Number(event.target.value) })}
          onClick={(event) => event.stopPropagation()}
        />
      </label>
      <div className={s.faderArea}>
        {volumeAutomated && (
          <button
            type="button"
            className={s.automated}
            aria-label={t("automation.removalConfirm", {
              target: t("mixer.volumeControl", { track: track.name }),
            })}
            onClick={(event) => {
              event.stopPropagation();
              removeAutomationForManualControl(volumeTarget);
            }}
          >
            {t("automation.badge")}
          </button>
        )}
        <Meter trackId={track.id} height={FADER_HEIGHT} width={6} />
        <div
          ref={faderRef}
          className={s.faderTrack}
          style={{ height: FADER_HEIGHT }}
          role="slider"
          tabIndex={volumeAutomated ? -1 : 0}
          aria-disabled={volumeAutomated}
          aria-label={t("mixer.volumeControl", { track: track.name })}
          aria-valuemin={FADER_MIN_DB}
          aria-valuemax={FADER_MAX_DB}
          aria-valuenow={track.mixer.volumeDb}
          aria-valuetext={
            track.mixer.volumeDb > FADER_MIN_DB
              ? t("mixer.decibelValue", { value: track.mixer.volumeDb.toFixed(1) })
              : t("mixer.muteLevel")
          }
          onPointerDown={onFaderPointerDown}
          onPointerMove={onFaderPointerMove}
          onPointerUp={stopFaderDrag}
          onPointerCancel={stopFaderDrag}
          onLostPointerCapture={stopFaderDrag}
          onDoubleClick={() => {
            if (!volumeAutomated) updateMixer(track.id, { volumeDb: 0 });
          }}
          onKeyDown={onFaderKeyDown}
        >
          <div
            className={s.faderThumb}
            style={{ top: dbToY(track.mixer.volumeDb, FADER_HEIGHT) - 7 }}
          />
        </div>
      </div>
      <div className={s.faderValue}>{formatDb(track.mixer.volumeDb)}</div>
      {!isMaster ? (
        <div className={s.ms}>
          <button
            type="button"
            className={`${s.msBtn} ${track.mixer.muted ? s.on : ""}`}
            aria-label={t("mixer.muteState", {
              track: track.name,
              state: track.mixer.muted ? t("common.on") : t("common.off"),
            })}
            aria-pressed={track.mixer.muted}
            onClick={(event) => {
              event.stopPropagation();
              updateMixer(track.id, { muted: !track.mixer.muted });
            }}
          >
            {track.mixer.muted ? t("mixer.muteOn") : t("mixer.muteOff")}
          </button>
          {track.type !== "bus" ? (
            <button
              type="button"
              className={`${s.msBtn} ${s.solo} ${track.mixer.soloed ? s.on : ""}`}
              aria-label={t("mixer.soloState", {
                track: track.name,
                state: track.mixer.soloed ? t("common.on") : t("common.off"),
              })}
              aria-pressed={track.mixer.soloed}
              onClick={(event) => {
                event.stopPropagation();
                updateMixer(track.id, { soloed: !track.mixer.soloed });
              }}
            >
              {track.mixer.soloed ? t("mixer.soloOn") : t("mixer.soloOff")}
            </button>
          ) : null}
          {track.type === "audio" || track.type === "instrument" || track.type === "drum" ? (
            <button
              type="button"
              className={`${s.msBtn} ${track.mixer.armed ? s.on : ""}`}
              title={armLocked ? t("recording.armLockedTitle") : t("timeline.recordArm")}
              aria-label={
                armLocked
                  ? t("recording.armLockedState", {
                      track: track.name,
                      state: track.mixer.armed ? t("common.on") : t("common.off"),
                    })
                  : t("mixer.recordArmState", {
                      track: track.name,
                      state: track.mixer.armed ? t("common.on") : t("common.off"),
                    })
              }
              aria-pressed={track.mixer.armed}
              disabled={armLocked}
              onClick={(event) => {
                event.stopPropagation();
                updateMixer(track.id, { armed: !track.mixer.armed });
              }}
            >
              {track.mixer.armed ? t("timeline.recordArmOn") : t("timeline.recordArmOff")}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function sameRoutingTargets(left: readonly Track[], right: readonly Track[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((track, index) => {
    const other = right[index];
    return other?.id === track.id && other.name === track.name && other.type === track.type;
  });
}

export const ChannelStrip = memo(
  ChannelStripComponent,
  (previous, next) =>
    previous.track === next.track &&
    sameRoutingTargets(previous.routingTargets, next.routingTargets),
);
