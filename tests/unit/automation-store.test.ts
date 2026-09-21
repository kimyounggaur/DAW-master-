import { beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { makeProject } from "../helpers/makeProject";

describe("automation project store", () => {
  beforeEach(() => {
    useHistoryStore.getState().clear();
    useProjectStore.getState().loadProject(makeProject());
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
  });

  it("creates one lane per target and keeps point beats sorted and unique", () => {
    const store = useProjectStore.getState();
    const laneId = store.addAutomationLane({ kind: "trackVolume", trackId: "track-1" });
    expect(laneId).toBeTruthy();
    expect(store.addAutomationLane({ kind: "trackVolume", trackId: "track-1" })).toBe(laneId);
    store.upsertAutomationPoint(laneId!, { beat: 4, value: 0, curve: "linear" });
    store.upsertAutomationPoint(laneId!, { beat: 1, value: -6, curve: "hold" });
    store.upsertAutomationPoint(laneId!, { beat: 4, value: 2, curve: "ease" });
    expect(useProjectStore.getState().project.automation[0]?.points).toEqual([
      { beat: 1, value: -6, curve: "hold" },
      { beat: 4, value: 2, curve: "ease" },
    ]);
  });

  it("cascades track and send deletion while keeping shifted send indexes valid", () => {
    const busA = useProjectStore.getState().addTrack("bus", "A");
    const busB = useProjectStore.getState().addTrack("bus", "B");
    const store = useProjectStore.getState();
    expect(store.addSend("track-1", busA)).toBe(true);
    expect(store.addSend("track-1", busB)).toBe(true);
    const first = store.addAutomationLane({ kind: "trackSend", trackId: "track-1", sendIndex: 0 });
    const second = store.addAutomationLane({ kind: "trackSend", trackId: "track-1", sendIndex: 1 });
    store.removeSend("track-1", busA);
    expect(
      useProjectStore.getState().project.automation.find((lane) => lane.id === first),
    ).toBeUndefined();
    expect(
      useProjectStore.getState().project.automation.find((lane) => lane.id === second)?.target,
    ).toMatchObject({ sendIndex: 0 });
    store.removeTrack("track-1");
    expect(useProjectStore.getState().project.automation).toEqual([]);
  });

  it("warns before a manual edit, removes the lane atomically, and undoes both", () => {
    const store = useProjectStore.getState();
    store.addAutomationLane({ kind: "trackVolume", trackId: "track-1" }, [
      { beat: 0, value: -9, curve: "linear" },
    ]);
    useHistoryStore.getState().clear();
    store.updateTrackMixer("track-1", { volumeDb: -3 });
    expect(confirm).toHaveBeenCalledOnce();
    expect(useProjectStore.getState().project.automation).toEqual([]);
    expect(useProjectStore.getState().project.tracks[0]?.mixer.volumeDb).toBe(-3);
    expect(useHistoryStore.getState().undo()).toBe(true);
    expect(useProjectStore.getState().project.automation).toHaveLength(1);
    expect(useProjectStore.getState().project.tracks[0]?.mixer.volumeDb).not.toBe(-3);
  });

  it("keeps an empty lane available while allowing base-value edits", () => {
    const store = useProjectStore.getState();
    const laneId = store.addAutomationLane({ kind: "trackVolume", trackId: "track-1" });
    store.updateTrackMixer("track-1", { volumeDb: -4 });

    expect(confirm).not.toHaveBeenCalled();
    expect(useProjectStore.getState().project.automation[0]?.id).toBe(laneId);
    expect(useProjectStore.getState().project.tracks[0]?.mixer.volumeDb).toBe(-4);
  });

  it("offers an explicit one-shot switch from automation to manual control", () => {
    const store = useProjectStore.getState();
    store.addAutomationLane({ kind: "trackPan", trackId: "track-1" }, [
      { beat: 0, value: -0.5, curve: "linear" },
    ]);
    useHistoryStore.getState().clear();
    vi.mocked(confirm).mockReturnValueOnce(false).mockReturnValueOnce(true);

    expect(store.removeAutomationForManualControl({ kind: "trackPan", trackId: "track-1" })).toBe(
      false,
    );
    expect(useProjectStore.getState().project.automation).toHaveLength(1);
    expect(confirm).toHaveBeenCalledTimes(1);

    expect(store.removeAutomationForManualControl({ kind: "trackPan", trackId: "track-1" })).toBe(
      true,
    );
    expect(useProjectStore.getState().project.automation).toEqual([]);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
  });
});
