import { describe, expect, it } from "vitest";
import { applyAutomationAtBeat, scheduleAutomationRange } from "@/audio/automation/schedule";
import type { Project } from "@/model/project";
import { FakeAudioParam } from "../helpers/fakeAudioContext";
import { makeProject } from "../helpers/makeProject";

function automatedProject(curve: "linear" | "hold" | "ease" = "linear"): Project {
  const project = makeProject();
  project.automation = [
    {
      id: "lane",
      target: { kind: "trackVolume", trackId: "track-1" },
      points: [
        { beat: 0, value: 0, curve },
        { beat: 4, value: 1, curve: "linear" },
      ],
    },
  ];
  return project;
}

describe("automation scheduling", () => {
  it("sets the exact lookahead-window start then schedules a linear endpoint", () => {
    const param = new FakeAudioParam();
    scheduleAutomationRange(
      automatedProject(),
      2,
      4,
      (beat) => 10 + beat,
      () => ({ param: param.asAudioParam(), mapValue: (value) => value }),
      { cancelExisting: true },
    );
    expect(param.calls).toEqual([
      { method: "cancelAndHoldAtTime", time: 12 },
      { method: "setValueAtTime", value: 0.5, time: 12 },
      { method: "linearRampToValueAtTime", value: 1, time: 14 },
    ]);
  });

  it("uses a discrete set at the hold boundary and bounded ramps for ease", () => {
    const hold = new FakeAudioParam();
    scheduleAutomationRange(
      automatedProject("hold"),
      0,
      4,
      (beat) => beat,
      () => ({ param: hold.asAudioParam(), mapValue: (value) => value }),
    );
    expect(hold.calls.at(-1)).toEqual({ method: "setValueAtTime", value: 1, time: 4 });

    const ease = new FakeAudioParam();
    scheduleAutomationRange(
      automatedProject("ease"),
      1,
      3,
      (beat) => beat,
      () => ({ param: ease.asAudioParam(), mapValue: (value) => value }),
    );
    const ramps = ease.calls.filter((call) => call.method === "linearRampToValueAtTime");
    expect(ramps).toHaveLength(12);
    expect(ramps.every((call) => call.time >= 1 && call.time <= 3)).toBe(true);
  });

  it("holds the first value until a lane whose first point is delayed begins", () => {
    const project = automatedProject();
    project.automation[0]!.points = [
      { beat: 4, value: 0, curve: "linear" },
      { beat: 8, value: 1, curve: "linear" },
    ];
    const param = new FakeAudioParam();

    scheduleAutomationRange(
      project,
      0,
      8,
      (beat) => beat,
      () => ({ param: param.asAudioParam(), mapValue: (value) => value }),
    );

    expect(param.calls).toEqual([
      { method: "setValueAtTime", value: 0, time: 0 },
      { method: "setValueAtTime", value: 0, time: 4 },
      { method: "linearRampToValueAtTime", value: 1, time: 8 },
    ]);
  });

  it("applies the stopped-position value immediately", () => {
    const param = new FakeAudioParam();
    applyAutomationAtBeat(automatedProject(), 3, 7, () => ({
      param: param.asAudioParam(),
      mapValue: (value) => value * 2,
    }));
    expect(param.calls).toEqual([
      { method: "cancelAndHoldAtTime", time: 7 },
      { method: "setValueAtTime", value: 1.5, time: 7 },
    ]);
  });
});
