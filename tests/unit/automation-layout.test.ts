import { describe, expect, it } from "vitest";
import {
  AUTOMATION_LANE_H,
  RULER_H,
  buildLayout,
  getAutomationLaneAtY,
  getTrackAtY,
} from "@/ui/timeline/timelineGeom";
import { makeProject } from "../helpers/makeProject";

describe("timeline automation lane geometry", () => {
  it("places expanded lanes below their track and excludes them from clip track hit testing", () => {
    const project = makeProject();
    project.automation = [
      {
        id: "lane",
        target: { kind: "trackVolume", trackId: "track-1" },
        points: [],
      },
    ];
    const track = project.tracks.find((candidate) => candidate.id === "track-1")!;
    const layout = buildLayout(project, new Set(["lane"]));
    const laneTop = RULER_H + track.height;
    expect(layout.automationLaneTops.get("lane")).toBe(laneTop);
    expect(getTrackAtY(layout, project, laneTop + 1)).toBeNull();
    expect(getAutomationLaneAtY(layout, project, laneTop + AUTOMATION_LANE_H / 2)?.id).toBe("lane");
    const followingTrack = project.tracks[1];
    expect(layout.trackTops.get(followingTrack!.id)).toBe(laneTop + AUTOMATION_LANE_H);
  });
});
