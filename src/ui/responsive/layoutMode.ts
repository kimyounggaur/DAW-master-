export const COMPACT_MAX_WIDTH = 767;
export const MEDIUM_MAX_WIDTH = 1279;

export type LayoutMode = "compact" | "medium" | "expanded";
export type CompactView = "timeline" | "launcher" | "mixer" | "editor";
export type OverlayPanel = "browser" | "inspector";

export function getLayoutMode(viewportWidth: number): LayoutMode {
  if (viewportWidth <= COMPACT_MAX_WIDTH) return "compact";
  if (viewportWidth <= MEDIUM_MAX_WIDTH) return "medium";
  return "expanded";
}

export function getBrowserLayoutMode(): LayoutMode {
  if (typeof window === "undefined") return "expanded";
  return getLayoutMode(window.innerWidth);
}
