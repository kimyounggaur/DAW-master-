import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { Step } from "@/model/note";
import { subscribePosition } from "@/audio/positionBus";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { t } from "@/i18n";
import s from "./StepSequencer.module.css";

interface Props {
  clipId: string;
}

const ROW_NAMES = [
  t("sequencer.rowShort.kick"),
  t("sequencer.rowShort.snare"),
  t("sequencer.rowShort.closedHat"),
  t("sequencer.rowShort.openHat"),
  t("sequencer.rowShort.clap"),
  t("sequencer.rowShort.lowTom"),
  t("sequencer.rowShort.highTom"),
  t("sequencer.rowShort.percussion"),
];
const ROW_ARIA_NAMES = [
  t("sequencer.row.kick"),
  t("sequencer.row.snare"),
  t("sequencer.row.closedHat"),
  t("sequencer.row.openHat"),
  t("sequencer.row.clap"),
  t("sequencer.row.lowTom"),
  t("sequencer.row.highTom"),
  t("sequencer.row.percussion"),
];

function capturePointer(target: HTMLElement, pointerId: number): void {
  try {
    target.setPointerCapture?.(pointerId);
  } catch {
    // Capture can fail if the pointer ended between dispatch and this handler.
  }
}

function releasePointer(target: HTMLElement, pointerId: number): void {
  try {
    if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
  } catch {
    // Lost capture is already equivalent to a completed gesture.
  }
}

export function StepSequencer({ clipId }: Props) {
  const clip = useProjectStore((state) => state.project.clips[clipId]);
  const setSteps = useProjectStore((state) => state.setClipSteps);
  const setSwing = useProjectStore((state) => state.setClipSwing);
  const [activeRow, setActiveRow] = useState(0);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const playingStepRef = useRef(-1);

  useEffect(() => {
    const togglePlayingData = (step: number, playing: boolean): void => {
      if (step < 0) return;
      const cells = gridRef.current?.querySelectorAll<HTMLElement>(`[data-step="${step}"]`);
      cells?.forEach((cell) => {
        if (playing) cell.dataset.playing = "true";
        else delete cell.dataset.playing;
      });
    };

    const unsubscribe = subscribePosition((positionBeats) => {
      const current = useProjectStore.getState().project.clips[clipId];
      let nextStep = -1;
      if (current?.type === "pattern") {
        const localBeat = positionBeats - current.startBeat;
        if (localBeat >= 0 && localBeat < current.lengthBeats) {
          const candidate = Math.floor(localBeat / (4 / current.stepCount));
          if (candidate < current.stepCount) nextStep = candidate;
        }
      }

      const previousStep = playingStepRef.current;
      if (previousStep === nextStep) return;
      togglePlayingData(previousStep, false);
      togglePlayingData(nextStep, true);
      playingStepRef.current = nextStep;
    });

    return () => {
      togglePlayingData(playingStepRef.current, false);
      playingStepRef.current = -1;
      unsubscribe();
    };
  }, [clipId]);

  useEffect(
    () => () => {
      const label = useHistoryStore.getState().groupLabel;
      if (label.startsWith(t("history.stepPrefix")) || label === t("history.swingAdjust")) {
        useHistoryStore.getState().endGroup();
      }
    },
    [],
  );

  const toggleStep = useCallback(
    (row: number, step: number): void => {
      const current = useProjectStore.getState().project.clips[clipId];
      if (!current || current.type !== "pattern") return;
      const steps = current.steps.map((cells, rowIndex) =>
        rowIndex === row ? cells.map((cell) => ({ ...cell })) : cells,
      );
      const cell = steps[row]?.[step];
      if (!cell) return;
      useHistoryStore.getState().pushBefore(t("history.stepToggle"));
      cell.on = !cell.on;
      if (cell.on && cell.velocity === 0) cell.velocity = 0.8;
      setSteps(clipId, steps);
    },
    [clipId, setSteps],
  );

  const setVelocity = useCallback(
    (row: number, step: number, velocity: number): void => {
      const current = useProjectStore.getState().project.clips[clipId];
      if (!current || current.type !== "pattern") return;
      const steps = current.steps.map((cells, rowIndex) =>
        rowIndex === row ? cells.map((cell) => ({ ...cell })) : cells,
      );
      const cell = steps[row]?.[step];
      if (!cell) return;
      cell.velocity = Math.max(0.05, Math.min(1, velocity));
      setSteps(clipId, steps);
    },
    [clipId, setSteps],
  );

  const selectRow = useCallback((row: number): void => setActiveRow(row), []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (event.key >= "1" && event.key <= "8") {
      event.preventDefault();
      setActiveRow(Number(event.key) - 1);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActiveRow((row) => (row + direction + ROW_NAMES.length) % ROW_NAMES.length);
    }
  };

  if (!clip || clip.type !== "pattern") return null;

  const gridClass = clip.stepCount === 32 ? `${s.grid} ${s.gridWide}` : s.grid;
  const velocityClass =
    clip.stepCount === 32 ? `${s.velocityRow} ${s.velocityRowWide}` : s.velocityRow;
  const stepsPerBeat = clip.stepCount === 16 ? 4 : 8;

  return (
    <div
      className={s.root}
      role="region"
      aria-label={t("sequencer.label")}
      tabIndex={0}
      onKeyDown={onKeyDown}
    >
      <div className={s.header}>
        <span>{t("sequencer.patternSteps", { count: clip.stepCount })}</span>
        <label className={s.swing}>
          <span>{t("sequencer.swingDisplay")}</span>
          <input
            aria-label={t("sequencer.swing")}
            type="range"
            min={0}
            max={0.5}
            step={0.01}
            value={clip.swing}
            aria-valuetext={t("common.percent", { value: Math.round(clip.swing * 100) })}
            onPointerDown={() => useHistoryStore.getState().beginGroup(t("history.swingAdjust"))}
            onPointerUp={() => useHistoryStore.getState().endGroup()}
            onPointerCancel={() => useHistoryStore.getState().endGroup()}
            onBlur={() => useHistoryStore.getState().endGroup()}
            onChange={(event) => {
              if (!useHistoryStore.getState().groupActive) {
                useHistoryStore.getState().pushBefore(t("history.swingAdjust"));
              }
              setSwing(clipId, Number(event.target.value));
            }}
          />
          <span>{Math.round(clip.swing * 100)}%</span>
        </label>
        <span className={s.hint}>{t("sequencer.focusHint")}</span>
      </div>
      <div ref={gridRef} className={gridClass} role="grid" aria-label={t("sequencer.gridLabel")}>
        {ROW_NAMES.map((label, row) => (
          <RowRender
            key={row}
            label={label}
            ariaLabel={ROW_ARIA_NAMES[row] ?? t("sequencer.rowNumber", { row: row + 1 })}
            row={row}
            active={row === activeRow}
            steps={clip.steps[row] ?? []}
            stepCount={clip.stepCount}
            stepsPerBeat={stepsPerBeat}
            onToggle={toggleStep}
            onSelect={selectRow}
          />
        ))}
      </div>
      <div className={velocityClass}>
        <div className={s.rowLabel}>{t("sequencer.velocity")}</div>
        {(clip.steps[activeRow] ?? []).map((cell, step) => (
          <VelocityControl
            key={step}
            row={activeRow}
            step={step}
            value={cell.velocity}
            onChange={setVelocity}
          />
        ))}
      </div>
    </div>
  );
}

interface RowRenderProps {
  label: string;
  ariaLabel: string;
  row: number;
  active: boolean;
  steps: readonly Step[];
  stepCount: number;
  stepsPerBeat: number;
  onToggle: (row: number, step: number) => void;
  onSelect: (row: number) => void;
}

const RowRender = memo(function RowRender(props: RowRenderProps) {
  return (
    <>
      <button
        type="button"
        className={`${s.rowLabel} ${s.rowButton} ${props.active ? s.activeRow : ""}`}
        aria-label={t("sequencer.rowSelection", { row: props.ariaLabel })}
        aria-pressed={props.active}
        onClick={() => props.onSelect(props.row)}
      >
        {props.row + 1}. {props.label}
      </button>
      {Array.from({ length: props.stepCount }, (_, step) => {
        const cell = props.steps[step];
        const on = !!cell?.on;
        const beatStart = step % props.stepsPerBeat === 0;
        const className = [s.cell, on ? s.on : "", beatStart ? s.beatStart : ""]
          .filter(Boolean)
          .join(" ");
        return (
          <button
            type="button"
            key={step}
            className={className}
            data-step={step}
            role="gridcell"
            aria-pressed={on}
            aria-label={t("sequencer.stepState", {
              row: props.ariaLabel,
              step: step + 1,
              state: on ? t("common.on") : t("common.off"),
            })}
            onPointerDown={(event) => {
              if (event.button === 0) capturePointer(event.currentTarget, event.pointerId);
            }}
            onPointerUp={(event) => releasePointer(event.currentTarget, event.pointerId)}
            onPointerCancel={(event) => releasePointer(event.currentTarget, event.pointerId)}
            onClick={() => props.onToggle(props.row, step)}
          >
            <span aria-hidden="true">{on ? "●" : ""}</span>
          </button>
        );
      })}
    </>
  );
});

interface VelocityControlProps {
  row: number;
  step: number;
  value: number;
  onChange: (row: number, step: number, value: number) => void;
}

const VelocityControl = memo(function VelocityControl({
  row,
  step,
  value,
  onChange,
}: VelocityControlProps) {
  const pointerRef = useRef<number | null>(null);

  const applyPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    onChange(row, step, 1 - (event.clientY - rect.top) / Math.max(1, rect.height));
  };

  const finishPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (pointerRef.current !== event.pointerId) return;
    pointerRef.current = null;
    useHistoryStore.getState().endGroup();
    releasePointer(event.currentTarget, event.pointerId);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const stepSize = event.shiftKey ? 0.01 : 0.05;
    let next: number | null = null;
    if (event.key === "ArrowUp" || event.key === "ArrowRight") next = value + stepSize;
    if (event.key === "ArrowDown" || event.key === "ArrowLeft") next = value - stepSize;
    if (event.key === "Home") next = 0.05;
    if (event.key === "End") next = 1;
    if (next === null) return;
    event.preventDefault();
    useHistoryStore.getState().pushBefore(t("history.stepVelocity"));
    onChange(row, step, next);
  };

  return (
    <div
      className={s.velBar}
      role="slider"
      tabIndex={0}
      aria-label={t("sequencer.velocityLabel", { row: row + 1, step: step + 1 })}
      aria-valuemin={5}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={t("common.percent", { value: Math.round(value * 100) })}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        pointerRef.current = event.pointerId;
        useHistoryStore.getState().beginGroup(t("history.stepVelocity"));
        capturePointer(event.currentTarget, event.pointerId);
        applyPointer(event);
      }}
      onPointerMove={(event) => {
        if (pointerRef.current === event.pointerId) applyPointer(event);
      }}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      onLostPointerCapture={finishPointer}
      onKeyDown={onKeyDown}
    >
      <div className={s.velFill} style={{ height: `${value * 100}%` }} />
    </div>
  );
});
