import { describe, expect, it, vi } from "vitest";
import {
  drawMissingSampleOverlay,
  MISSING_SAMPLE_LABEL,
} from "@/ui/timeline/missingSampleDrawing";

describe("missing sample timeline indicator", () => {
  it("draws clipped diagonal stripes and a warning glyph with supplied theme colors", () => {
    const context = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      globalAlpha: 1,
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "start",
    } as unknown as CanvasRenderingContext2D;

    drawMissingSampleOverlay(
      context,
      { x: 10, y: 20, width: 80, height: 32 },
      "var-danger",
      "var-foreground",
    );

    expect(context.rect).toHaveBeenCalledWith(10, 20, 80, 32);
    expect(vi.mocked(context.moveTo).mock.calls.length).toBeGreaterThan(3);
    expect(context.stroke).toHaveBeenCalled();
    expect(context.fill).toHaveBeenCalledOnce();
    expect(context.fillText).toHaveBeenCalledWith("!", 81, 16);
    expect(context.fillStyle).toBe("var-foreground");
    expect(MISSING_SAMPLE_LABEL).toBe("샘플 없음");
  });
});
