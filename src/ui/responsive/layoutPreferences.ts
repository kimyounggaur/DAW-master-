export const LAYOUT_PREFERENCES_KEY = "flowdaw:layout:v1";

export type ResizablePanel = "left" | "right" | "bottom";

export interface LayoutPreferences {
  leftPanelWidth: number;
  rightPanelWidth: number;
  bottomPanelHeight: number;
}

export const DEFAULT_LAYOUT_PREFERENCES: LayoutPreferences = {
  leftPanelWidth: 240,
  rightPanelWidth: 320,
  bottomPanelHeight: 240,
};

export const PANEL_SIZE_RANGES: Record<
  ResizablePanel,
  { readonly min: number; readonly max: number }
> = {
  left: { min: 180, max: 420 },
  right: { min: 240, max: 520 },
  bottom: { min: 140, max: 480 },
};

type LayoutStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): LayoutStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function clampPanelSize(panel: ResizablePanel, value: number): number {
  const range = PANEL_SIZE_RANGES[panel];
  const finiteValue = Number.isFinite(value)
    ? value
    : DEFAULT_LAYOUT_PREFERENCES[panelField(panel)];
  return Math.round(Math.max(range.min, Math.min(range.max, finiteValue)));
}

function panelField(panel: ResizablePanel): keyof LayoutPreferences {
  if (panel === "left") return "leftPanelWidth";
  if (panel === "right") return "rightPanelWidth";
  return "bottomPanelHeight";
}

function parseSize(value: unknown, panel: ResizablePanel): number {
  return clampPanelSize(panel, typeof value === "number" ? value : Number.NaN);
}

export function readLayoutPreferences(
  storage: Pick<LayoutStorage, "getItem"> | null = browserStorage(),
): LayoutPreferences {
  if (!storage) return { ...DEFAULT_LAYOUT_PREFERENCES };
  try {
    const parsed = JSON.parse(
      storage.getItem(LAYOUT_PREFERENCES_KEY) ?? "null",
    ) as Partial<LayoutPreferences> | null;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_LAYOUT_PREFERENCES };
    return {
      leftPanelWidth: parseSize(parsed.leftPanelWidth, "left"),
      rightPanelWidth: parseSize(parsed.rightPanelWidth, "right"),
      bottomPanelHeight: parseSize(parsed.bottomPanelHeight, "bottom"),
    };
  } catch {
    return { ...DEFAULT_LAYOUT_PREFERENCES };
  }
}

export function persistLayoutPreferences(
  preferences: LayoutPreferences,
  storage: Pick<LayoutStorage, "setItem"> | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(
      LAYOUT_PREFERENCES_KEY,
      JSON.stringify({
        leftPanelWidth: clampPanelSize("left", preferences.leftPanelWidth),
        rightPanelWidth: clampPanelSize("right", preferences.rightPanelWidth),
        bottomPanelHeight: clampPanelSize("bottom", preferences.bottomPanelHeight),
      }),
    );
  } catch {
    // Layout persistence is best effort; resizing remains available for this session.
  }
}
