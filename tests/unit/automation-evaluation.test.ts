import { describe, expect, it } from "vitest";
import { evaluateAutomationAt, smoothstep } from "@/audio/automation/evaluate";
import { normalizeAutomationPoints } from "@/model/automation";

describe("automation evaluation", () => {
  it("uses exact endpoint values and linear interpolation", () => {
    const points = [
      { beat: 0, value: -12, curve: "linear" as const },
      { beat: 4, value: 0, curve: "linear" as const },
    ];
    expect(evaluateAutomationAt(points, -1)).toBe(-12);
    expect(evaluateAutomationAt(points, 2)).toBe(-6);
    expect(evaluateAutomationAt(points, 4)).toBe(0);
    expect(evaluateAutomationAt(points, 8)).toBe(0);
  });

  it("supports hold and smoothstep ease curves", () => {
    expect(
      evaluateAutomationAt(
        [
          { beat: 0, value: 1, curve: "hold" },
          { beat: 4, value: 9, curve: "linear" },
        ],
        3.999,
      ),
    ).toBe(1);
    expect(smoothstep(0.5)).toBe(0.5);
    expect(
      evaluateAutomationAt(
        [
          { beat: 0, value: 0, curve: "ease" },
          { beat: 4, value: 8, curve: "linear" },
        ],
        1,
      ),
    ).toBeCloseTo(1.25);
  });

  it("sorts points, removes invalid data, and keeps the last duplicate beat", () => {
    expect(
      normalizeAutomationPoints([
        { beat: 4, value: 2, curve: "linear" },
        { beat: -1, value: 1, curve: "hold" },
        { beat: 4, value: 3, curve: "ease" },
        { beat: Number.NaN, value: 1, curve: "linear" },
      ]),
    ).toEqual([
      { beat: 0, value: 1, curve: "hold" },
      { beat: 4, value: 3, curve: "ease" },
    ]);
  });
});
