import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function hexToken(css: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`--${escaped}:\\s*(#[0-9a-f]{6})`, "i").exec(css);
  if (!match?.[1]) throw new Error(`Missing hexadecimal CSS token --${name}`);
  return match[1];
}

function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return channel(1) * 0.2126 + channel(3) * 0.7152 + channel(5) * 0.0722;
}

function contrast(first: string, second: string): number {
  const brighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (brighter + 0.05) / (darker + 0.05);
}

describe("dark theme text contrast", () => {
  const css = readFileSync(new URL("../../src/index.css", import.meta.url), "utf8");

  it.each([
    ["fg-0", "bg-0"],
    ["fg-1", "bg-1"],
    ["fg-2", "bg-2"],
    ["fg-2", "bg-3"],
    ["on-accent", "accent"],
  ])("keeps --%s on --%s at WCAG AA contrast", (foreground, background) => {
    expect(contrast(hexToken(css, foreground), hexToken(css, background))).toBeGreaterThanOrEqual(
      4.5,
    );
  });
});
