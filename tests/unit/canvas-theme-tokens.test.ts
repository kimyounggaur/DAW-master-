import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const canvasSources = [
  "src/ui/pianoRoll/PianoRollCanvas.ts",
  "src/ui/timeline/TimelineCanvas.ts",
  "src/ui/timeline/waveformCanvasCache.ts",
  "src/ui/timeline/ClipDragHandler.ts",
];

describe("canvas theme tokens", () => {
  it.each(canvasSources)("keeps %s free of literal colors", (sourcePath) => {
    const source = readFileSync(new URL(`../../${sourcePath}`, import.meta.url), "utf8");

    expect(source).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
    expect(source).not.toMatch(/rgba?\(/iu);
  });
});
