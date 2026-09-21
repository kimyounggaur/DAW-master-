import { useRef } from "react";
import type { Param } from "@/audio/devices/types";
import { t } from "@/i18n";
import { createDoubleTapDetector } from "./pointerGestures";

interface Props {
  param: Param;
  value: number;
  onChange: (v: number) => void;
  automated?: boolean;
  onRequestManualControl?: () => void;
}

function paramRangeNormalize(p: Param, value: number): number {
  if (p.scale === "log") {
    const lo = Math.log(Math.max(0.0001, p.min));
    const hi = Math.log(Math.max(0.0001, p.max));
    return (Math.log(Math.max(0.0001, value)) - lo) / (hi - lo);
  }
  return (value - p.min) / (p.max - p.min);
}

function paramRangeDenormalize(p: Param, n: number): number {
  const clamped = Math.max(0, Math.min(1, n));
  if (p.scale === "log") {
    const lo = Math.log(Math.max(0.0001, p.min));
    const hi = Math.log(Math.max(0.0001, p.max));
    return Math.exp(lo + (hi - lo) * clamped);
  }
  return p.min + (p.max - p.min) * clamped;
}

export function Knob({ param, value, onChange, automated = false, onRequestManualControl }: Props) {
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startN: number;
    moved: boolean;
  } | null>(null);
  const doubleTapRef = useRef(createDoubleTapDetector());

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || automated) return;
    event.preventDefault();
    event.currentTarget.focus();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startN: paramRangeNormalize(param, value),
      moved: false,
    };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      dragRef.current = null;
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 6) {
      drag.moved = true;
      doubleTapRef.current.reset();
    }
    const dy = (event.clientY - drag.startY) / 200;
    const sensitivity = event.shiftKey ? 0.1 : 1;
    onChange(paramRangeDenormalize(param, drag.startN - dy * sensitivity));
  };

  const finishPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // The browser may have already released capture for a cancelled pointer.
    }
    if (
      event.type === "pointerup" &&
      event.pointerType === "touch" &&
      !drag.moved &&
      doubleTapRef.current.push({ x: event.clientX, y: event.clientY, time: event.timeStamp })
    ) {
      onChange(param.default);
    }
  };

  const onDoubleClick = () => onChange(param.default);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (automated) return;
    const current = paramRangeNormalize(param, value);
    const fineStep = event.shiftKey ? 0.001 : 0.01;
    let next: number | null = null;
    if (event.key === "ArrowUp" || event.key === "ArrowRight") next = current + fineStep;
    if (event.key === "ArrowDown" || event.key === "ArrowLeft") next = current - fineStep;
    if (event.key === "PageUp") next = current + 0.1;
    if (event.key === "PageDown") next = current - 0.1;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = 1;
    if (event.key === "Escape") next = paramRangeNormalize(param, param.default);
    if (next === null) return;
    event.preventDefault();
    onChange(paramRangeDenormalize(param, next));
  };

  const norm = paramRangeNormalize(param, value);
  const rot = -135 + norm * 270;
  const decimals = Math.abs(value) < 10 ? 2 : Math.abs(value) < 100 ? 1 : 0;
  const valueText = formatAccessibleValue(value, decimals, param.unit);

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
      <div
        title={param.label}
        role="slider"
        tabIndex={automated ? -1 : 0}
        aria-disabled={automated}
        aria-label={t("control.knobLabel", {
          label: param.label,
          automation: automated ? `, ${t("automation.active")}` : "",
        })}
        aria-valuemin={param.min}
        aria-valuemax={param.max}
        aria-valuenow={value}
        aria-valuetext={valueText}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onLostPointerCapture={finishPointer}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
        style={{
          position: "relative",
          width: 44,
          height: 44,
          background: "var(--bg-1)",
          border: "1px solid var(--border)",
          borderRadius: "50%",
          cursor: automated ? "not-allowed" : "ns-resize",
          touchAction: "none",
          userSelect: "none",
        }}
      >
        <div
          style={{
            position: "absolute",
            width: 2,
            height: 14,
            background: "var(--accent)",
            left: "calc(50% - 1px)",
            top: 7,
            transformOrigin: "1px 14px",
            transform: `rotate(${rot}deg)`,
          }}
        />
      </div>
      {automated && (
        <button
          type="button"
          aria-label={t("control.automationLabel", { label: param.label })}
          title={t("automation.removalConfirm", { target: param.label })}
          onClick={onRequestManualControl}
          style={{
            padding: 0,
            border: 0,
            color: "var(--accent-2)",
            background: "transparent",
            fontSize: 9,
            textDecoration: "underline",
            cursor: "pointer",
          }}
        >
          {t("automation.badge")}
        </button>
      )}
      <span style={{ fontSize: 10, color: "var(--fg-2)" }}>{param.label}</span>
      <span style={{ fontSize: 10, color: "var(--fg-1)" }}>
        {value.toFixed(decimals)}
        {param.unit ?? ""}
      </span>
    </div>
  );
}

function formatAccessibleValue(value: number, decimals: number, unit?: string): string {
  const localizedUnit: Record<string, string> = {
    dB: t("unit.decibels"),
    Hz: t("unit.hertz"),
    ms: t("unit.milliseconds"),
    s: t("unit.seconds"),
    "%": t("unit.percent"),
  };
  const suffix = unit ? (localizedUnit[unit] ?? unit) : "";
  return `${value.toFixed(decimals)}${suffix ? ` ${suffix}` : ""}`;
}
