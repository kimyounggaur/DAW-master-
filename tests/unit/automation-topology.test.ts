import { describe, expect, it } from "vitest";
import { automationBindingTopologyKey } from "@/audio/automation/realtime";
import { makeProject } from "../helpers/makeProject";

describe("automation binding topology", () => {
  it("changes when an automated send is retargeted without editing its lane", () => {
    const project = makeProject({
      tracks: [
        {
          id: "source",
          type: "audio",
          mixer: {
            sends: [{ targetTrackId: "bus-a", amountDb: -12, preFader: false }],
          },
          clips: [],
        },
        { id: "bus-a", type: "bus", clips: [] },
        { id: "bus-b", type: "bus", clips: [] },
      ],
    });
    project.automation = [
      {
        id: "send-lane",
        target: { kind: "trackSend", trackId: "source", sendIndex: 0 },
        points: [{ beat: 0, value: -24, curve: "linear" }],
      },
    ];
    const before = automationBindingTopologyKey(project);

    project.tracks[0]!.mixer.sends[0]!.targetTrackId = "bus-b";

    expect(automationBindingTopologyKey(project)).not.toBe(before);
  });

  it("ignores unrelated base mixer values and empty lanes", () => {
    const project = makeProject();
    project.automation = [
      {
        id: "empty",
        target: { kind: "trackVolume", trackId: "track-1" },
        points: [],
      },
    ];
    const before = automationBindingTopologyKey(project);

    project.tracks[0]!.mixer.volumeDb = -9;

    expect(automationBindingTopologyKey(project)).toBe(before);
  });
});
