import { t } from "@/i18n";

export const MISSING_SAMPLE_LABEL = t("timeline.missingSample");

export interface MissingSampleRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Paint the striped body and warning glyph for a missing audio sample. */
export function drawMissingSampleOverlay(
  ctx: CanvasRenderingContext2D,
  rect: MissingSampleRect,
  dangerColor: string,
  foregroundColor: string,
): void {
  const { x, y, width, height } = rect;
  if (height <= 0 || width <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  ctx.globalAlpha *= 0.72;
  ctx.strokeStyle = dangerColor;
  ctx.lineWidth = 2;
  const stripeGap = 9;
  for (let offset = -height; offset < width + height; offset += stripeGap) {
    ctx.beginPath();
    ctx.moveTo(x + offset, y + height);
    ctx.lineTo(x + offset + height, y);
    ctx.stroke();
  }
  ctx.restore();

  if (width < 14) return;
  const iconX = x + width - 9;
  const iconY = y - 6;
  ctx.fillStyle = dangerColor;
  ctx.beginPath();
  ctx.moveTo(iconX, iconY - 5);
  ctx.lineTo(iconX + 6, iconY + 5);
  ctx.lineTo(iconX - 6, iconY + 5);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = foregroundColor;
  ctx.font = "bold 8px Inter, system-ui";
  ctx.textAlign = "center";
  ctx.fillText("!", iconX, iconY + 2);
  ctx.textAlign = "start";
}
