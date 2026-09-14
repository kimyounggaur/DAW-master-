import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createManualClock } from "@/audio/clock";
import {
  collectUpcomingSampleIds,
  installSamplePrefetch,
} from "@/audio/samplePrefetch";
import {
  configurePositionBus,
  seek,
  setPositionPlaying,
} from "@/audio/positionBus";
import { getDecodedSample } from "@/storage/opfs";
import { useLauncherStore } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { makeProject } from "../helpers/makeProject";

vi.mock("@/storage/opfs", () => ({
  getDecodedSample: vi.fn(async () => null),
}));

async function flushPrefetch(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("upcoming sample prefetch", () => {
  let cleanup: (() => void) | null = null;

  beforeEach(() => {
    cleanup?.();
    cleanup = null;
    vi.mocked(getDecodedSample).mockClear();
    useLauncherStore.setState({
      active: {},
      pending: {},
      command: null,
      commandSequence: 0,
    });
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      metronomeOn: false,
    });
  });

  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  it("uses the time-signature denominator and includes clips overlapping now", () => {
    const project = makeProject({
      timeSig: [6, 8],
      tracks: [
        {
          id: "audio",
          type: "audio",
          clips: [
            { type: "audio", startBeat: 8, lengthBeats: 4, sampleId: "shared" },
            { type: "audio", startBeat: 33, lengthBeats: 2, sampleId: "shared" },
            { type: "audio", startBeat: 34, lengthBeats: 2, sampleId: "at-end" },
            { type: "audio", startBeat: 6, lengthBeats: 4, sampleId: "already-ended" },
          ],
        },
      ],
    });

    // 6/8 = 3 quarter-note beats per bar, so eight bars spans [10, 34).
    expect(
      collectUpcomingSampleIds({
        project,
        positionBeat: 10,
        loop: { enabled: false, startBeat: 0, endBeat: 16 },
        launcher: { active: {}, pending: {} },
      }),
    ).toEqual(["shared"]);
  });

  it("follows the transport loop and includes active and pending launcher audio", () => {
    const project = makeProject({
      tracks: [
        {
          id: "audio",
          type: "audio",
          clips: [
            { id: "loop-body", type: "audio", startBeat: 5, lengthBeats: 1, sampleId: "body" },
            { id: "loop-tail", type: "audio", startBeat: 15, lengthBeats: 1, sampleId: "tail" },
            { id: "before-loop", type: "audio", startBeat: 2, lengthBeats: 1, sampleId: "before" },
            { id: "after-loop", type: "audio", startBeat: 17, lengthBeats: 1, sampleId: "after" },
            { id: "active", type: "audio", startBeat: 40, lengthBeats: 4, sampleId: "active-sample" },
            { id: "pending", type: "audio", startBeat: 44, lengthBeats: 4, sampleId: "pending-sample" },
          ],
        },
      ],
    });
    const track = project.tracks.find((candidate) => candidate.id === "audio");
    if (!track) throw new Error("audio track missing from fixture");
    track.timelineClips = track.timelineClips.filter(
      (clipId) => clipId !== "active" && clipId !== "pending",
    );

    expect(
      collectUpcomingSampleIds({
        project,
        positionBeat: 14,
        loop: { enabled: true, startBeat: 4, endBeat: 16 },
        launcher: {
          active: {
            audio: {
              clipId: "active",
              launchedAtBeat: 12,
              launchId: "launch-active",
            },
          },
          pending: {
            audio: {
              trackId: "audio",
              clipId: "pending",
              launchAtBeat: 16,
              launchId: "launch-pending",
            },
          },
        },
      }),
    ).toEqual(["body", "tail", "active-sample", "pending-sample"]);
  });

  it("prefetches from audio-layer play, seek, project, and launcher transitions", async () => {
    const clock = createManualClock();
    const project = makeProject({
      tracks: [
        {
          id: "audio",
          type: "audio",
          clips: [
            { id: "timeline", type: "audio", lengthBeats: 64, sampleId: "timeline-sample" },
            { id: "launcher", type: "audio", startBeat: 80, lengthBeats: 4, sampleId: "launcher-sample" },
          ],
        },
      ],
    });
    const track = project.tracks.find((candidate) => candidate.id === "audio");
    if (!track) throw new Error("audio track missing from fixture");
    track.timelineClips = ["timeline"];
    useProjectStore.setState({ project, projectLoadRevision: 0 });
    configurePositionBus(
      clock,
      project.meta.bpm,
      useTransportStore.getState().loop,
      false,
    );
    cleanup = installSamplePrefetch();

    setPositionPlaying(true);
    await flushPrefetch();
    expect(getDecodedSample).toHaveBeenCalledWith("timeline-sample");

    vi.mocked(getDecodedSample).mockClear();
    seek(4);
    await flushPrefetch();
    expect(getDecodedSample).toHaveBeenCalledWith("timeline-sample");

    vi.mocked(getDecodedSample).mockClear();
    useProjectStore.getState().loadProject(project);
    await flushPrefetch();
    expect(getDecodedSample).toHaveBeenCalledWith("timeline-sample");

    vi.mocked(getDecodedSample).mockClear();
    useLauncherStore.getState().setActive("audio", {
      clipId: "launcher",
      launchedAtBeat: 4,
      launchId: "launch-1",
    });
    await flushPrefetch();
    expect(getDecodedSample).toHaveBeenCalledWith("launcher-sample");

    cleanup();
    cleanup = null;
    vi.mocked(getDecodedSample).mockClear();
    seek(8);
    useLauncherStore.getState().setActive("audio", null);
    await flushPrefetch();
    expect(getDecodedSample).not.toHaveBeenCalled();
  });
});
