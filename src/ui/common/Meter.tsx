import { useEffect, useRef } from "react";
import { subscribeMeter, type MeterReading } from "@/audio/meterBus";

interface Props {
  trackId: string;
  height?: number;
  width?: number;
}

export function Meter({ trackId, height = 200, width = 8 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const peakHoldRef = useRef(0);
  const peakHoldTimeRef = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const styles = getComputedStyle(canvas);
    const colors = {
      background: styles.getPropertyValue("--bg-0").trim(),
      rms: styles.getPropertyValue("--accent-2").trim(),
      peak: styles.getPropertyValue("--accent").trim(),
      clip: styles.getPropertyValue("--danger").trim(),
      hold: styles.getPropertyValue("--fg-0").trim(),
      mark: styles.getPropertyValue("--border").trim(),
    };

    const draw = ({ rms, peak }: MeterReading, now: number): void => {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = colors.background;
      ctx.fillRect(0, 0, width, height);

      const peakDb = 20 * Math.log10(Math.max(peak, 0.00001));
      const rmsDb = 20 * Math.log10(Math.max(rms, 0.00001));

      const drawBar = (db: number, color: string): void => {
        const norm = Math.max(0, Math.min(1, (db + 60) / 66)); // -60..+6
        const h = norm * height;
        ctx.fillStyle = color;
        ctx.fillRect(0, height - h, width, h);
      };
      drawBar(rmsDb, colors.rms);
      // peak overlay
      const peakNorm = Math.max(0, Math.min(1, (peakDb + 60) / 66));
      ctx.fillStyle = peakDb > -1 ? colors.clip : colors.peak;
      ctx.fillRect(0, height - peakNorm * height - 1, width, 1);

      // peak hold
      if (peakNorm > peakHoldRef.current) {
        peakHoldRef.current = peakNorm;
        peakHoldTimeRef.current = now;
      } else if (now - peakHoldTimeRef.current > 1500) {
        peakHoldRef.current = Math.max(0, peakHoldRef.current - 0.005);
      }
      ctx.fillStyle = colors.hold;
      ctx.fillRect(0, height - peakHoldRef.current * height - 1, width, 1);

      // -6 mark
      ctx.fillStyle = colors.mark;
      const mark6 = ((-6 + 60) / 66) * height;
      ctx.fillRect(0, height - mark6, width, 1);
    };

    draw({ rms: 0, peak: 0 }, performance.now());
    return subscribeMeter(trackId, draw);
  }, [trackId, width, height]);

  return <canvas ref={canvasRef} style={{ width, height, display: "block" }} />;
}
