import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "@/state/projectStore";
import { useUiStore } from "@/state/uiStore";
import { makeProject } from "../helpers/makeProject";

describe("mixer routing store actions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          { id: "source", type: "audio", name: "Source" },
          { id: "other-source", type: "instrument", name: "Other source" },
          { id: "bus-a", type: "bus", name: "Bus A" },
          { id: "bus-b", type: "bus", name: "Bus B" },
        ],
      }),
      projectLoadRevision: 0,
    });
    useUiStore.setState({ toast: null });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("adds, updates, clamps, and removes a validated send", () => {
    const store = useProjectStore.getState();

    expect(store.addSend("source", "bus-a", { amountDb: -18, preFader: true })).toBe(true);
    expect(
      useProjectStore.getState().project.tracks.find((track) => track.id === "source")?.mixer
        .sends,
    ).toEqual([{ targetTrackId: "bus-a", amountDb: -18, preFader: true }]);

    expect(
      useProjectStore.getState().updateSend("source", "bus-a", {
        targetTrackId: "bus-b",
        amountDb: 99,
        preFader: false,
      }),
    ).toBe(true);
    expect(
      useProjectStore.getState().project.tracks.find((track) => track.id === "source")?.mixer
        .sends,
    ).toEqual([{ targetTrackId: "bus-b", amountDb: 6, preFader: false }]);

    useProjectStore.getState().removeSend("source", "bus-b");
    expect(
      useProjectStore.getState().project.tracks.find((track) => track.id === "source")?.mixer
        .sends,
    ).toEqual([]);
  });

  it("blocks duplicate, invalid-target, and cyclic routes with an error toast", () => {
    expect(useProjectStore.getState().addSend("source", "bus-a")).toBe(true);
    expect(useProjectStore.getState().addSend("source", "bus-a")).toBe(false);
    expect(useUiStore.getState().toast).toMatchObject({ kind: "error" });

    expect(useProjectStore.getState().addSend("source", "other-source")).toBe(false);
    expect(useUiStore.getState().toast?.message).toContain("bus 또는 master");

    expect(useProjectStore.getState().addSend("bus-a", "bus-b")).toBe(true);
    expect(useProjectStore.getState().addSend("bus-b", "bus-a")).toBe(false);
    expect(useUiStore.getState().toast?.message).toContain("순환");
  });

  it("removes inbound sends when their target track is deleted", () => {
    expect(useProjectStore.getState().addSend("source", "bus-a")).toBe(true);
    expect(useProjectStore.getState().addSend("bus-b", "bus-a")).toBe(true);

    useProjectStore.getState().removeTrack("bus-a");

    const tracks = useProjectStore.getState().project.tracks;
    expect(tracks.some((track) => track.id === "bus-a")).toBe(false);
    expect(tracks.flatMap((track) => track.mixer.sends)).not.toContainEqual(
      expect.objectContaining({ targetTrackId: "bus-a" }),
    );
  });

  it("protects the single master and persists its soft-clipper bypass", () => {
    const master = useProjectStore
      .getState()
      .project.tracks.find((track) => track.type === "master");
    expect(master).toBeDefined();
    if (!master) return;

    expect(useProjectStore.getState().addTrack("master", "Second Master")).toBe(master.id);
    expect(
      useProjectStore.getState().project.tracks.filter((track) => track.type === "master"),
    ).toHaveLength(1);

    useProjectStore.getState().updateTrackMixer(master.id, { softClipperBypass: true });
    expect(
      useProjectStore.getState().project.tracks.find((track) => track.id === master.id)?.mixer
        .softClipperBypass,
    ).toBe(true);

    useProjectStore.getState().removeTrack(master.id);
    expect(
      useProjectStore.getState().project.tracks.some((track) => track.id === master.id),
    ).toBe(true);
  });
});
