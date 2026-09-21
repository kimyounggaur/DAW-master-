import type { Project } from "@/model/project";
import type { Track } from "@/model/track";
import type { AutomationLane } from "@/model/automation";

export const HEADER_W = 200;
export const RULER_H = 24;
export const AUTOMATION_LANE_H = 72;

export interface TimelineLayout {
  headerW: number;
  rulerH: number;
  trackTops: Map<string, number>;
  automationLaneTops: Map<string, number>;
  totalContentH: number;
}

export function buildLayout(
  project: Project,
  expandedAutomationLaneIds: ReadonlySet<string> = new Set(),
): TimelineLayout {
  const trackTops = new Map<string, number>();
  const automationLaneTops = new Map<string, number>();
  let y = RULER_H;
  for (const t of project.tracks) {
    trackTops.set(t.id, y);
    y += t.height;
    for (const lane of project.automation) {
      if (lane.target.trackId !== t.id || !expandedAutomationLaneIds.has(lane.id)) continue;
      automationLaneTops.set(lane.id, y);
      y += AUTOMATION_LANE_H;
    }
  }
  return { headerW: HEADER_W, rulerH: RULER_H, trackTops, automationLaneTops, totalContentH: y };
}

export function beatToX(beat: number, zoomX: number, scrollX: number): number {
  return HEADER_W + (beat * zoomX - scrollX);
}

export function xToBeat(x: number, zoomX: number, scrollX: number): number {
  return (x - HEADER_W + scrollX) / zoomX;
}

export function getTrackAtY(layout: TimelineLayout, project: Project, y: number): Track | null {
  if (y < layout.rulerH) return null;
  for (const t of project.tracks) {
    const top = layout.trackTops.get(t.id) ?? 0;
    if (y >= top && y < top + t.height) return t;
  }
  return null;
}

export function getAutomationLaneAtY(
  layout: TimelineLayout,
  project: Project,
  y: number,
): AutomationLane | null {
  for (const lane of project.automation) {
    const top = layout.automationLaneTops.get(lane.id);
    if (top !== undefined && y >= top && y < top + AUTOMATION_LANE_H) return lane;
  }
  return null;
}
