import { useRef } from "react";
import {
  automationTargetKey,
  type AutomationLane,
  type AutomationPoint,
  type AutomationTarget,
} from "@/model/automation";
import { evaluateAutomationAt } from "@/audio/automation/evaluate";
import { getAutomationBaseValue } from "@/audio/automation/targets";
import { DEVICE_LABELS, getSchedulableDeviceParams } from "@/audio/devices/registry";
import { getPositionBeats } from "@/audio/positionBus";
import { t } from "@/i18n";
import { snapBeat } from "@/model/time";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { automationTargetLabel } from "./automationLabels";
import s from "./AutomationEditor.module.css";

interface Range {
  min: number;
  max: number;
}

function targetRange(target: AutomationTarget): Range {
  if (target.kind === "trackVolume" || target.kind === "trackSend") return { min: -60, max: 12 };
  if (target.kind === "trackPan") return { min: -1, max: 1 };
  if (!("deviceId" in target)) return { min: 0, max: 1 };
  const project = useProjectStore.getState().project;
  const device = project.tracks
    .find((track) => track.id === target.trackId)
    ?.devices.find((candidate) => candidate.id === target.deviceId);
  const param = device
    ? getSchedulableDeviceParams(device.kind).find((candidate) => candidate.id === target.paramId)
    : undefined;
  return { min: param?.min ?? 0, max: param?.max ?? 1 };
}

function targetOptions(trackId: string): Array<{ label: string; target: AutomationTarget }> {
  const project = useProjectStore.getState().project;
  const track = project.tracks.find((candidate) => candidate.id === trackId);
  if (!track) return [];
  const options: Array<{ label: string; target: AutomationTarget }> = [
    { label: t("automation.volume"), target: { kind: "trackVolume", trackId } },
    { label: t("automation.pan"), target: { kind: "trackPan", trackId } },
  ];
  track.mixer.sends.forEach((send, sendIndex) => {
    const destination = project.tracks.find((candidate) => candidate.id === send.targetTrackId);
    options.push({
      label: t("automation.sendOption", {
        number: sendIndex + 1,
        target: destination?.name ?? t("automation.noTarget"),
      }),
      target: { kind: "trackSend", trackId, sendIndex },
    });
  });
  track.devices.forEach((device) => {
    getSchedulableDeviceParams(device.kind).forEach((param) => {
      options.push({
        label: t("automation.deviceOption", {
          device: DEVICE_LABELS[device.kind] ?? t("automation.device"),
          parameter: param.label,
        }),
        target: { kind: "deviceParam", trackId, deviceId: device.id, paramId: param.id },
      });
    });
  });
  return options;
}

function curveLabel(curve: AutomationPoint["curve"]): string {
  if (curve === "hold") return t("automation.curve.hold");
  if (curve === "ease") return t("automation.curve.ease");
  return t("automation.curve.linear");
}

interface PointGraphProps {
  lane: AutomationLane;
}

function PointGraph({ lane }: PointGraphProps) {
  const project = useProjectStore((state) => state.project);
  const upsertPoint = useProjectStore((state) => state.upsertAutomationPoint);
  const removePoint = useProjectStore((state) => state.removeAutomationPoint);
  const selectPoint = useUiStore((state) => state.selectAutomationPoint);
  const selectedBeat = useUiStore((state) =>
    state.selectedAutomationLaneId === lane.id ? state.selectedAutomationPointBeat : null,
  );
  const graphRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{ pointerId: number; beat: number } | null>(null);
  const range = targetRange(lane.target);
  const endBeat = Math.max(4, project.arrangement.lengthBars * project.meta.timeSig[0]);
  const toX = (beat: number) => Math.max(0, Math.min(1000, (beat / endBeat) * 1000));
  const toY = (value: number) => 120 - ((value - range.min) / (range.max - range.min)) * 120;
  const fromPointer = (event: React.PointerEvent<SVGSVGElement>): AutomationPoint => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top));
    const rawBeat = rect.width > 0 ? (x / rect.width) * endBeat : 0;
    const beat = snapBeat(rawBeat, useUiStore.getState().snap, project.meta.timeSig);
    const value = range.max - (rect.height > 0 ? y / rect.height : 0) * (range.max - range.min);
    return { beat, value: Math.max(range.min, Math.min(range.max, value)), curve: "linear" };
  };
  const sampledPath = (() => {
    if (lane.points.length === 0) return "";
    return Array.from({ length: 129 }, (_, index) => {
      const beat = (endBeat * index) / 128;
      const value = evaluateAutomationAt(lane.points, beat) ?? range.min;
      return `${index === 0 ? "M" : "L"}${toX(beat)},${toY(value)}`;
    }).join(" ");
  })();

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.target as Element;
    const pointBeat = target.getAttribute("data-point-beat");
    const point =
      pointBeat === null
        ? fromPointer(event)
        : lane.points.find((p) => p.beat === Number(pointBeat));
    if (!point) return;
    useHistoryStore
      .getState()
      .beginGroup(
        pointBeat === null ? t("history.automationPointAdd") : t("history.automationPointMove"),
      );
    if (pointBeat === null) upsertPoint(lane.id, point);
    selectPoint(lane.id, point.beat);
    dragRef.current = { pointerId: event.pointerId, beat: point.beat };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const current = useProjectStore
      .getState()
      .project.automation.find((candidate) => candidate.id === lane.id)
      ?.points.find((point) => point.beat === drag.beat);
    const next = fromPointer(event);
    next.curve = current?.curve ?? "linear";
    upsertPoint(lane.id, next, drag.beat);
    drag.beat = next.beat;
    selectPoint(lane.id, next.beat);
  };
  const finish = (event: React.PointerEvent<SVGSVGElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    useHistoryStore.getState().endGroup();
    if (event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <div className={s.graphWrap}>
      <svg
        ref={graphRef}
        className={s.graph}
        viewBox="0 0 1000 120"
        preserveAspectRatio="none"
        role="group"
        aria-label={t("automation.graphLabel", {
          target: automationTargetLabel(lane.target, project),
        })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
      >
        <path className={s.curve} d={sampledPath} />
        {lane.points.map((point) => (
          <circle
            key={point.beat}
            data-point-beat={point.beat}
            className={point.beat === selectedBeat ? s.pointSelected : s.point}
            cx={toX(point.beat)}
            cy={toY(point.value)}
            r={7}
            onDoubleClick={(event) => {
              event.stopPropagation();
              useHistoryStore.getState().pushBefore(t("history.automationPointDelete"));
              removePoint(lane.id, point.beat);
              selectPoint(lane.id, null);
            }}
          />
        ))}
      </svg>
      <div className={s.pointList} aria-label={t("automation.pointList")}>
        {lane.points.map((point) => (
          <button
            type="button"
            key={point.beat}
            className={point.beat === selectedBeat ? s.selectedPointButton : s.pointButton}
            aria-label={t("automation.pointLabel", {
              beat: point.beat.toFixed(2),
              value: point.value.toFixed(2),
              curve: curveLabel(point.curve),
            })}
            aria-valuetext={t("automation.pointValueText", { value: point.value.toFixed(2) })}
            onClick={() => selectPoint(lane.id, point.beat)}
            onKeyDown={(event) => {
              if (event.key === "Delete" || event.key === "Backspace") {
                event.preventDefault();
                useHistoryStore.getState().pushBefore(t("history.automationPointDelete"));
                removePoint(lane.id, point.beat);
                selectPoint(lane.id, null);
              } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                useHistoryStore.getState().pushBefore(t("history.automationPointMove"));
                const delta = (event.shiftKey ? 1 : 0.25) * (event.key === "ArrowLeft" ? -1 : 1);
                const nextBeat = Math.max(0, point.beat + delta);
                upsertPoint(lane.id, { ...point, beat: nextBeat }, point.beat);
                selectPoint(lane.id, nextBeat);
              } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                event.preventDefault();
                useHistoryStore.getState().pushBefore(t("history.automationPointValue"));
                const direction = event.key === "ArrowUp" ? 1 : -1;
                const fraction = event.shiftKey ? 0.1 : 0.01;
                const nextValue = Math.max(
                  range.min,
                  Math.min(range.max, point.value + direction * (range.max - range.min) * fraction),
                );
                upsertPoint(lane.id, { ...point, value: nextValue }, point.beat);
                selectPoint(lane.id, point.beat);
              }
            }}
          >
            {point.beat.toFixed(2)} / {point.value.toFixed(2)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AutomationEditor() {
  const project = useProjectStore((state) => state.project);
  const selectedTrackId = useUiStore((state) => state.selectedTrackId);
  const selectedLaneId = useUiStore((state) => state.selectedAutomationLaneId);
  const selectedBeat = useUiStore((state) => state.selectedAutomationPointBeat);
  const expanded = useUiStore((state) => state.expandedAutomationLaneIds);
  const selectPoint = useUiStore((state) => state.selectAutomationPoint);
  const toggleLane = useUiStore((state) => state.toggleAutomationLane);
  const addLane = useProjectStore((state) => state.addAutomationLane);
  const removeLane = useProjectStore((state) => state.removeAutomationLane);
  const upsertAutomationPoint = useProjectStore((state) => state.upsertAutomationPoint);
  const setCurve = useProjectStore((state) => state.setAutomationPointCurve);
  const track = project.tracks.find((candidate) => candidate.id === selectedTrackId);
  const lanes = project.automation.filter((lane) => lane.target.trackId === track?.id);
  const selectedLane = lanes.find((lane) => lane.id === selectedLaneId) ?? lanes[0];
  const options = track ? targetOptions(track.id) : [];
  const usedTargets = new Set(lanes.map((lane) => automationTargetKey(lane.target)));

  if (!track) return <div className={s.empty}>{t("automation.selectTrack")}</div>;
  return (
    <section className={s.root} aria-label={t("automation.editorLabel", { track: track.name })}>
      <header className={s.header}>
        <strong>{t("automation.heading", { track: track.name })}</strong>
        <div className={s.headerActions}>
          {selectedLane ? (
            <button
              type="button"
              className={s.addPointButton}
              onClick={() => {
                const range = targetRange(selectedLane.target);
                const beat = snapBeat(
                  getPositionBeats(),
                  useUiStore.getState().snap,
                  project.meta.timeSig,
                );
                const value =
                  evaluateAutomationAt(selectedLane.points, beat) ??
                  getAutomationBaseValue(selectedLane.target, project) ??
                  range.min;
                useHistoryStore.getState().pushBefore(t("history.automationPointAdd"));
                upsertAutomationPoint(selectedLane.id, { beat, value, curve: "linear" });
                selectPoint(selectedLane.id, beat);
              }}
            >
              {t("automation.addPointAtPlayhead")}
            </button>
          ) : null}
          <select
            aria-label={t("automation.addTarget")}
            defaultValue=""
            onChange={(event) => {
              const option = options[Number(event.target.value)];
              if (!option) return;
              const range = targetRange(option.target);
              const baseValue = getAutomationBaseValue(option.target, project) ?? range.min;
              const id = addLane(option.target, [{ beat: 0, value: baseValue, curve: "linear" }]);
              if (id) {
                if (!useUiStore.getState().expandedAutomationLaneIds.has(id)) toggleLane(id);
                selectPoint(id, null);
              }
              event.currentTarget.value = "";
            }}
          >
            <option value="">{t("automation.addTargetPlaceholder")}</option>
            {options.map((option, index) => (
              <option
                key={`${automationTargetKey(option.target)}:${index}`}
                value={index}
                disabled={usedTargets.has(automationTargetKey(option.target))}
              >
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </header>
      <nav className={s.lanes} aria-label={t("automation.lanes")}>
        {lanes.map((lane) => (
          <div key={lane.id} className={s.laneTab}>
            <button
              type="button"
              className={lane.id === selectedLane?.id ? s.activeLane : s.laneButton}
              aria-expanded={expanded.has(lane.id)}
              onClick={() => {
                selectPoint(lane.id, null);
                if (!expanded.has(lane.id)) toggleLane(lane.id);
              }}
            >
              {expanded.has(lane.id) ? "▼" : "▶"} {automationTargetLabel(lane.target, project)}{" "}
              {lane.points.length > 0 ? (
                <span className={s.automationBadge}>{t("automation.active")}</span>
              ) : null}
            </button>
            <button
              type="button"
              className={s.removeLane}
              aria-label={t("automation.laneDelete", {
                target: automationTargetLabel(lane.target, project),
              })}
              onClick={() => removeLane(lane.id)}
            >
              ×
            </button>
          </div>
        ))}
      </nav>
      {selectedLane ? (
        <PointGraph lane={selectedLane} />
      ) : (
        <div className={s.empty}>{t("automation.empty")}</div>
      )}
      {selectedLane && selectedBeat !== null && (
        <label className={s.curveSelect}>
          {t("automation.selectedCurve")}
          <select
            value={
              selectedLane.points.find((point) => point.beat === selectedBeat)?.curve ?? "linear"
            }
            onChange={(event) => {
              useHistoryStore.getState().pushBefore(t("history.automationCurveChange"));
              setCurve(
                selectedLane.id,
                selectedBeat,
                event.target.value as AutomationPoint["curve"],
              );
            }}
          >
            <option value="linear">{t("automation.curve.linear")}</option>
            <option value="hold">{t("automation.curve.hold")}</option>
            <option value="ease">{t("automation.curve.ease")}</option>
          </select>
        </label>
      )}
    </section>
  );
}
