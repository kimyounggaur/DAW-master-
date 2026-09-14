import { memo, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import type { Send, Track } from "@/model/track";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { Meter } from "@/ui/common/Meter";
import { createDoubleTapDetector } from "@/ui/common/pointerGestures";
import { DEVICE_LABELS } from "@/audio/devices/registry";
import s from "./Mixer.module.css";

interface Props {
  track: Track;
  routingTargets: readonly Track[];
}

interface SendControlProps {
  send: Send;
  sourceTrack: Track;
  routingTargets: readonly Track[];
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

function SendControl({ send, sourceTrack, routingTargets }: SendControlProps) {
  const updateSend = useProjectStore((state) => state.updateSend);
  const removeSend = useProjectStore((state) => state.removeSend);
  const targetExists = routingTargets.some((target) => target.id === send.targetTrackId);
  const controlLabel = `${sourceTrack.name} 센드`;

  return (
    <div className={s.send} aria-label={controlLabel}>
      <div className={s.sendTopRow}>
        <select
          className={s.sendTarget}
          aria-label={`${controlLabel} 대상`}
          value={send.targetTrackId}
          onChange={(event) =>
            updateSend(sourceTrack.id, send.targetTrackId, {
              targetTrackId: event.target.value,
            })
          }
          onClick={(event) => event.stopPropagation()}
        >
          {!targetExists ? <option value={send.targetTrackId}>대상 없음</option> : null}
          {routingTargets.map((target) => (
            <option key={target.id} value={target.id}>
              {target.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={s.sendPosition}
          aria-label={`${controlLabel} ${send.preFader ? "페이더 전" : "페이더 후"}`}
          aria-pressed={send.preFader}
          title={send.preFader ? "Pre-fader send" : "Post-fader send"}
          onClick={(event) => {
            event.stopPropagation();
            updateSend(sourceTrack.id, send.targetTrackId, {
              preFader: !send.preFader,
            });
          }}
        >
          {send.preFader ? "Pre" : "Post"}
        </button>
        <button
          type="button"
          className={s.removeSend}
          aria-label={`${controlLabel} 제거`}
          title="Send 제거"
          onClick={(event) => {
            event.stopPropagation();
            removeSend(sourceTrack.id, send.targetTrackId);
          }}
        >
          ×
        </button>
      </div>
      <div className={s.sendLevelRow}>
        <input
          className={s.sendLevel}
          type="range"
          min={FADER_MIN_DB}
          max={FADER_MAX_DB}
          step={0.5}
          value={send.amountDb}
          aria-label={`${controlLabel} 레벨 (dB)`}
          aria-valuetext={
            send.amountDb > FADER_MIN_DB ? `${send.amountDb.toFixed(1)} 데시벨` : "음소거 수준"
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
  const addSend = useProjectStore((state) => state.addSend);
  const upsertDevice = useProjectStore((state) => state.upsertDevice);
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

  const updateFaderFromClientY = (clientY: number): void => {
    const trackElement = faderRef.current;
    if (!trackElement) return;
    const rect = trackElement.getBoundingClientRect();
    const db = yToDb(clientY - rect.top, rect.height);
    updateMixer(track.id, { volumeDb: clampFaderDb(db) });
  };

  const onFaderPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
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
      aria-label={`${track.name} 채널`}
      onClick={() => selectTrack(track.id)}
    >
      <div className={s.colorBand} style={{ background: track.color }} />
      <div className={s.name} title={track.name}>
        {track.name}
      </div>
      <div className={s.inserts} aria-label={`${track.name} 인서트`}>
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
            aria-label={`${track.name}에 EQ 인서트 추가`}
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
        <div className={s.sends} aria-label={`${track.name} 센드`}>
          <div className={s.sectionTitle}>Sends</div>
          {track.mixer.sends.map((send) => (
            <SendControl
              key={send.targetTrackId}
              send={send}
              sourceTrack={track}
              routingTargets={sendTargets}
            />
          ))}
          <button
            type="button"
            className={s.addSend}
            disabled={!nextSendTarget}
            aria-label={
              nextSendTarget
                ? `${track.name}에서 ${nextSendTarget.name}(으)로 센드 추가`
                : `${track.name}에 추가할 수 있는 센드 없음`
            }
            title={nextSendTarget ? `Send to ${nextSendTarget.name}` : "사용 가능한 bus가 없습니다"}
            onClick={(event) => {
              event.stopPropagation();
              if (nextSendTarget) addSend(track.id, nextSendTarget.id);
            }}
          >
            + Send
          </button>
        </div>
      ) : (
        <div className={s.masterSafety}>
          <div className={s.sectionTitle}>Output safety</div>
          <button
            type="button"
            className={`${s.softClipper} ${track.mixer.softClipperBypass ? s.bypassed : ""}`}
            aria-label={`마스터 소프트 클리퍼 ${track.mixer.softClipperBypass ? "꺼짐" : "켜짐"}`}
            aria-pressed={track.mixer.softClipperBypass ?? false}
            onClick={(event) => {
              event.stopPropagation();
              updateMixer(track.id, {
                softClipperBypass: !(track.mixer.softClipperBypass ?? false),
              });
            }}
          >
            Soft clip {track.mixer.softClipperBypass ? "Off" : "On"}
          </button>
        </div>
      )}

      <label className={s.panLabel}>
        Pan
        <input
          className={s.pan}
          type="range"
          min={-1}
          max={1}
          step={0.01}
          value={track.mixer.pan}
          aria-label={`${track.name} 팬`}
          aria-valuetext={
            track.mixer.pan === 0
              ? "가운데"
              : track.mixer.pan < 0
                ? `왼쪽 ${Math.round(Math.abs(track.mixer.pan) * 100)} 퍼센트`
                : `오른쪽 ${Math.round(track.mixer.pan * 100)} 퍼센트`
          }
          onChange={(event) => updateMixer(track.id, { pan: Number(event.target.value) })}
          onClick={(event) => event.stopPropagation()}
        />
      </label>
      <div className={s.faderArea}>
        <Meter trackId={track.id} height={FADER_HEIGHT} width={6} />
        <div
          ref={faderRef}
          className={s.faderTrack}
          style={{ height: FADER_HEIGHT }}
          role="slider"
          tabIndex={0}
          aria-label={`${track.name} 볼륨`}
          aria-valuemin={FADER_MIN_DB}
          aria-valuemax={FADER_MAX_DB}
          aria-valuenow={track.mixer.volumeDb}
          aria-valuetext={
            track.mixer.volumeDb > FADER_MIN_DB
              ? `${track.mixer.volumeDb.toFixed(1)} 데시벨`
              : "음소거 수준"
          }
          onPointerDown={onFaderPointerDown}
          onPointerMove={onFaderPointerMove}
          onPointerUp={stopFaderDrag}
          onPointerCancel={stopFaderDrag}
          onLostPointerCapture={stopFaderDrag}
          onDoubleClick={() => updateMixer(track.id, { volumeDb: 0 })}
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
            aria-label={`${track.name} 음소거 ${track.mixer.muted ? "켜짐" : "꺼짐"}`}
            aria-pressed={track.mixer.muted}
            onClick={(event) => {
              event.stopPropagation();
              updateMixer(track.id, { muted: !track.mixer.muted });
            }}
          >
            {track.mixer.muted ? "M ✓" : "M"}
          </button>
          {track.type !== "bus" ? (
            <button
              type="button"
              className={`${s.msBtn} ${s.solo} ${track.mixer.soloed ? s.on : ""}`}
              aria-label={`${track.name} 솔로 ${track.mixer.soloed ? "켜짐" : "꺼짐"}`}
              aria-pressed={track.mixer.soloed}
              onClick={(event) => {
                event.stopPropagation();
                updateMixer(track.id, { soloed: !track.mixer.soloed });
              }}
            >
              {track.mixer.soloed ? "S ✓" : "S"}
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
