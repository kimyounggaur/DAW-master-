import { describe, expect, it } from "vitest";
import { scheduleAutomationRange } from "@/audio/automation/schedule";
import { makeProject } from "../helpers/makeProject";
import { FakeAudioParam } from "../helpers/fakeAudioContext";

describe("realtime/offline automation parity", () => {
  it("uses the same scheduling path for equivalent target bindings", () => {
    const project = makeProject();
    project.automation = [
      {
        id: "lane",
        target: { kind: "trackPan", trackId: "track-1" },
        points: [
          { beat: 0, value: -1, curve: "ease" },
          { beat: 8, value: 1, curve: "linear" },
        ],
      },
    ];
    const realtime = new FakeAudioParam();
    const offline = new FakeAudioParam();
    const schedule = (param: FakeAudioParam) =>
      scheduleAutomationRange(
        project,
        2,
        6,
        (beat) => (beat - 2) * 0.5,
        () => ({ param: param.asAudioParam(), mapValue: (value) => value }),
        { cancelExisting: true },
      );
    schedule(realtime);
    schedule(offline);
    expect(offline.calls).toEqual(realtime.calls);
  });
});
