import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { t } from "@/i18n";
import s from "./PanelResizeHandle.module.css";

interface DragState {
  pointerId: number;
  startCoordinate: number;
  startValue: number;
}

export interface PanelResizeHandleProps {
  axis: "x" | "y";
  direction: 1 | -1;
  value: number;
  min: number;
  max: number;
  label: string;
  className?: string | undefined;
  onChange: (value: number) => void;
  onCommit?: (() => void) | undefined;
}

export function calculateResizedValue(
  startValue: number,
  coordinateDelta: number,
  direction: 1 | -1,
  min: number,
  max: number,
): number {
  return Math.round(Math.max(min, Math.min(max, startValue + coordinateDelta * direction)));
}

export function PanelResizeHandle({
  axis,
  direction,
  value,
  min,
  max,
  label,
  className,
  onChange,
  onCommit,
}: PanelResizeHandleProps) {
  const dragRef = useRef<DragState | null>(null);

  const coordinate = (event: PointerEvent<HTMLDivElement>): number =>
    axis === "x" ? event.clientX : event.clientY;

  const updateFromPointer = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    onChange(
      calculateResizedValue(
        drag.startValue,
        coordinate(event) - drag.startCoordinate,
        direction,
        min,
        max,
      ),
    );
  };

  const finishPointer = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    updateFromPointer(event);
    dragRef.current = null;
    onCommit?.();
    if (
      typeof event.currentTarget.hasPointerCapture === "function" &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 24 : 8;
    let coordinateDelta = 0;
    if (axis === "x" && event.key === "ArrowLeft") coordinateDelta = -step;
    if (axis === "x" && event.key === "ArrowRight") coordinateDelta = step;
    if (axis === "y" && event.key === "ArrowUp") coordinateDelta = -step;
    if (axis === "y" && event.key === "ArrowDown") coordinateDelta = step;
    if (event.key === "Home") {
      event.preventDefault();
      onChange(min);
      onCommit?.();
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      onChange(max);
      onCommit?.();
      return;
    }
    if (coordinateDelta === 0) return;
    event.preventDefault();
    onChange(calculateResizedValue(value, coordinateDelta, direction, min, max));
    onCommit?.();
  };

  return (
    <div
      className={`${s.handle} ${axis === "x" ? s.vertical : s.horizontal}${className ? ` ${className}` : ""}`}
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      aria-valuetext={t("common.pixels", { value: Math.round(value) })}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        dragRef.current = {
          pointerId: event.pointerId,
          startCoordinate: coordinate(event),
          startValue: value,
        };
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={updateFromPointer}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      onLostPointerCapture={() => {
        dragRef.current = null;
      }}
    />
  );
}
