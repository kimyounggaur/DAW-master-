import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { useRecordingStore } from "@/state/recordingStore";
import { AUTOMATION_LANE_H, HEADER_W, RULER_H } from "./timelineGeom";
import { automationTargetLabel } from "@/ui/automation/automationLabels";
import { t } from "@/i18n";
import s from "./TrackHeaders.module.css";

export function TrackHeaders() {
  const project = useProjectStore((st) => st.project);
  const tracks = project.tracks;
  const scrollY = useUiStore((st) => st.scrollY);
  const selectedTrackId = useUiStore((st) => st.selectedTrackId);
  const updateMixer = useProjectStore((st) => st.updateTrackMixer);
  const removeAutomationForManualControl = useProjectStore(
    (st) => st.removeAutomationForManualControl,
  );
  const renameTrack = useProjectStore((st) => st.renameTrack);
  const selectTrack = useUiStore((st) => st.selectTrack);
  const expandedLaneIds = useUiStore((st) => st.expandedAutomationLaneIds);
  const toggleAutomationLane = useUiStore((st) => st.toggleAutomationLane);
  const selectAutomationPoint = useUiStore((st) => st.selectAutomationPoint);
  const recordingPhase = useRecordingStore((state) => state.phase);
  const armLocked = recordingPhase !== "idle" && recordingPhase !== "error";

  let y = 0;
  return (
    <div
      className={s.layer}
      style={{
        top: RULER_H,
        width: HEADER_W,
      }}
      role="group"
      aria-label={t("timeline.trackHeaders")}
    >
      <div className={s.content} style={{ transform: `translateY(${-scrollY}px)` }}>
        {tracks.flatMap((track) => {
          const rowY = y;
          y += track.height;
          const lanes = project.automation.filter((lane) => lane.target.trackId === track.id);
          const volumeTarget = { kind: "trackVolume" as const, trackId: track.id };
          const panTarget = { kind: "trackPan" as const, trackId: track.id };
          const volumeAutomated = lanes.some(
            (lane) => lane.points.length > 0 && lane.target.kind === "trackVolume",
          );
          const panAutomated = lanes.some(
            (lane) => lane.points.length > 0 && lane.target.kind === "trackPan",
          );
          const rows = [
            <div
              key={track.id}
              className={`${s.row} ${selectedTrackId === track.id ? s.selected : ""}`}
              style={{ top: rowY, height: track.height }}
              onPointerDown={() => selectTrack(track.id)}
            >
              <div className={s.color} style={{ background: track.color }} />
              <input
                className={s.name}
                value={track.name}
                aria-label={t("timeline.trackName", { track: track.name })}
                onChange={(e) => renameTrack(track.id, e.target.value)}
                onClick={(e) => e.stopPropagation()}
              />
              <div className={s.controls}>
                <button
                  type="button"
                  className={`${s.btn} ${track.mixer.muted ? s.muted : ""}`}
                  title={t("mixer.mute")}
                  aria-label={t("mixer.muteState", {
                    track: track.name,
                    state: track.mixer.muted ? t("common.on") : t("common.off"),
                  })}
                  aria-pressed={track.mixer.muted}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateMixer(track.id, { muted: !track.mixer.muted });
                  }}
                >
                  {track.mixer.muted ? t("mixer.muteOn") : t("mixer.muteOff")}
                </button>
                <button
                  type="button"
                  className={`${s.btn} ${track.mixer.soloed ? s.soloed : ""}`}
                  title={t("mixer.solo")}
                  aria-label={t("mixer.soloState", {
                    track: track.name,
                    state: track.mixer.soloed ? t("common.on") : t("common.off"),
                  })}
                  aria-pressed={track.mixer.soloed}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateMixer(track.id, { soloed: !track.mixer.soloed });
                  }}
                >
                  {track.mixer.soloed ? t("mixer.soloOn") : t("mixer.soloOff")}
                </button>
                {(track.type === "audio" ||
                  track.type === "instrument" ||
                  track.type === "drum") && (
                  <button
                    type="button"
                    className={`${s.btn} ${s.recordBtn} ${track.mixer.armed ? s.armed : ""}`}
                    title={armLocked ? t("recording.armLockedTitle") : t("timeline.recordArm")}
                    aria-label={
                      armLocked
                        ? t("recording.armLockedState", {
                            track: track.name,
                            state: track.mixer.armed ? t("common.on") : t("common.off"),
                          })
                        : t("timeline.recordArmState", {
                            track: track.name,
                            state: track.mixer.armed ? t("common.on") : t("common.off"),
                          })
                    }
                    aria-pressed={track.mixer.armed}
                    disabled={armLocked}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateMixer(track.id, { armed: !track.mixer.armed });
                    }}
                  >
                    {track.mixer.armed ? t("timeline.recordArmOn") : t("timeline.recordArmOff")}
                  </button>
                )}
              </div>
              {track.height >= 56 && (
                <div className={s.faderWrap}>
                  {volumeAutomated && (
                    <button
                      type="button"
                      className={s.automated}
                      aria-label={t("automation.removalConfirm", {
                        target: automationTargetLabel(volumeTarget, project),
                      })}
                      onClick={(event) => {
                        event.stopPropagation();
                        removeAutomationForManualControl(volumeTarget);
                      }}
                    >
                      A
                    </button>
                  )}
                  <input
                    className={s.fader}
                    type="range"
                    min={-60}
                    max={6}
                    step={0.1}
                    value={track.mixer.volumeDb}
                    disabled={volumeAutomated}
                    aria-label={t("mixer.volumeControl", { track: track.name })}
                    aria-valuetext={
                      track.mixer.volumeDb <= -60
                        ? t("mixer.muteLevel")
                        : t("mixer.decibelValue", { value: track.mixer.volumeDb.toFixed(1) })
                    }
                    onChange={(e) => updateMixer(track.id, { volumeDb: Number(e.target.value) })}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              )}
              {track.height >= 56 && (
                <div className={s.panWrap}>
                  {panAutomated && (
                    <button
                      type="button"
                      className={s.automated}
                      aria-label={t("automation.removalConfirm", {
                        target: automationTargetLabel(panTarget, project),
                      })}
                      onClick={(event) => {
                        event.stopPropagation();
                        removeAutomationForManualControl(panTarget);
                      }}
                    >
                      A
                    </button>
                  )}
                  <span>{t("mixer.panShort")}</span>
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
                    onChange={(e) => updateMixer(track.id, { pan: Number(e.target.value) })}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              )}
            </div>,
          ];
          for (const lane of lanes) {
            if (!expandedLaneIds.has(lane.id)) continue;
            const laneY = y;
            y += AUTOMATION_LANE_H;
            rows.push(
              <div
                key={`automation-${lane.id}`}
                className={s.automationRow}
                style={{ top: laneY, height: AUTOMATION_LANE_H }}
              >
                <button
                  type="button"
                  className={s.automationToggle}
                  aria-expanded="true"
                  aria-label={t("automation.laneCollapse", {
                    target: automationTargetLabel(lane.target, project),
                  })}
                  onClick={() => toggleAutomationLane(lane.id)}
                >
                  ▼ {automationTargetLabel(lane.target, project)}
                </button>
                <button
                  type="button"
                  className={s.automationEdit}
                  onClick={() => {
                    selectTrack(track.id);
                    selectAutomationPoint(lane.id, null);
                    const ui = useUiStore.getState();
                    ui.setBottomTab("automation");
                    if (ui.layoutMode === "compact") ui.setCompactView("editor");
                  }}
                >
                  {t("timeline.automationEdit")}
                </button>
              </div>,
            );
          }
          return rows;
        })}
      </div>
    </div>
  );
}
