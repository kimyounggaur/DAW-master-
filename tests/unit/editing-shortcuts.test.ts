// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { seek } from "@/audio/positionBus";
import { useClipboardStore } from "@/state/clipboardStore";
import { useHistoryStore } from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { resetRecordingRuntime, useRecordingStore } from "@/state/recordingStore";
import { useTransportStore } from "@/state/transportStore";
import { primarySelectedClipId, useUiStore } from "@/state/uiStore";
import { handleGlobalShortcut } from "@/ui/shortcuts";
import { makeProject } from "../helpers/makeProject";

vi.mock("@/audio/engine", () => ({
  engine: {
    init: vi.fn().mockResolvedValue(undefined),
    currentTime: 0,
  },
}));

const help = {
  toggleHelp: vi.fn(),
  closeHelp: vi.fn(),
};

function keyEvent(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key,
    ...(key === " " ? { code: "Space" } : {}),
    cancelable: true,
    ...init,
  });
}

describe("Phase 6 editing commands", () => {
  beforeEach(() => {
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "audio-1",
            type: "audio",
            clips: [
              { id: "clip-a", type: "audio", startBeat: 1, lengthBeats: 2 },
              { id: "clip-b", type: "audio", startBeat: 5, lengthBeats: 1 },
            ],
          },
          { id: "audio-2", type: "audio", clips: [] },
          {
            id: "instrument-1",
            type: "instrument",
            clips: [
              {
                id: "midi-a",
                type: "midi",
                notes: [{ id: "note-a", pitch: 60, startBeat: 0, lengthBeats: 1, velocity: 0.8 }],
              },
            ],
          },
        ],
      }),
    });
    useUiStore.setState({
      selectedTrackId: "audio-1",
      selectedClipIds: new Set(),
      selectedNoteIds: new Set(),
      snap: "1/16",
      toast: null,
    });
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      lastCommand: "stop",
      commandRevision: 0,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
    });
    useClipboardStore.getState().clear();
    useHistoryStore.getState().clear();
    resetRecordingRuntime();
    help.toggleHelp.mockReset();
    help.closeHelp.mockReset();
    seek(0);
  });

  it("supports replace, add, and toggle selection with a derived primary id", () => {
    const ui = useUiStore.getState();
    ui.selectClips(["clip-a"], "replace");
    ui.selectClips(["clip-b"], "add");
    expect([...useUiStore.getState().selectedClipIds]).toEqual(["clip-a", "clip-b"]);
    expect(primarySelectedClipId(useUiStore.getState())).toBe("clip-b");

    ui.selectClips(["clip-a"], "toggle");
    expect([...useUiStore.getState().selectedClipIds]).toEqual(["clip-b"]);
    ui.selectNotes(["note-a"], "replace");
    expect([...useUiStore.getState().selectedNoteIds]).toEqual(["note-a"]);
  });

  it("deep-copies clipboard data and regenerates clip and note ids", () => {
    useUiStore.getState().selectClips(["midi-a"], "replace");
    expect(useClipboardStore.getState().copyClips(["midi-a"])).toBe(1);
    useProjectStore.getState().setClipNotes("midi-a", []);

    const copied = useClipboardStore.getState().clips[0];
    expect(copied?.type).toBe("midi");
    if (!copied || copied.type !== "midi") return;
    expect(copied.notes).toHaveLength(1);

    const ids = useProjectStore.getState().duplicateClips(["midi-a"], { beatOffset: 4 });
    expect(ids).toHaveLength(1);
    expect(ids[0]).not.toBe("midi-a");

    useProjectStore.getState().setClipNotes("midi-a", copied.notes);
    const secondIds = useProjectStore.getState().duplicateClips(["midi-a"], { beatOffset: 8 });
    const duplicate = useProjectStore.getState().project.clips[secondIds[0] ?? ""];
    expect(duplicate?.type).toBe("midi");
    if (duplicate?.type === "midi") expect(duplicate.notes[0]?.id).not.toBe("note-a");
  });

  it("moves clips between compatible tracks atomically and rejects incompatible tracks", () => {
    useProjectStore
      .getState()
      .updateClips([{ clipId: "clip-a", patch: { trackId: "audio-2", startBeat: 3 } }]);
    let project = useProjectStore.getState().project;
    expect(project.clips["clip-a"]?.trackId).toBe("audio-2");
    expect(project.tracks.find((track) => track.id === "audio-1")?.timelineClips).not.toContain(
      "clip-a",
    );
    expect(project.tracks.find((track) => track.id === "audio-2")?.timelineClips).toContain(
      "clip-a",
    );

    useProjectStore
      .getState()
      .updateClips([{ clipId: "clip-a", patch: { trackId: "instrument-1" } }]);
    project = useProjectStore.getState().project;
    expect(project.clips["clip-a"]?.trackId).toBe("audio-2");
  });

  it("copies and pastes the selected clips at the playhead as one undo step", async () => {
    useUiStore.getState().selectClips(["clip-a", "clip-b"], "replace");
    await handleGlobalShortcut(keyEvent("c", { ctrlKey: true }), help);
    seek(8);
    await handleGlobalShortcut(keyEvent("v", { ctrlKey: true }), help);

    const selected = [...useUiStore.getState().selectedClipIds];
    expect(selected).toHaveLength(2);
    expect(selected.every((id) => id !== "clip-a" && id !== "clip-b")).toBe(true);
    expect(selected.map((id) => useProjectStore.getState().project.clips[id]?.startBeat)).toEqual([
      8, 12,
    ]);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);

    expect(useHistoryStore.getState().undo()).toBe(true);
    expect(Object.keys(useProjectStore.getState().project.clips)).toHaveLength(3);
  });

  it("splits selected audio clips with a non-destructive source offset", async () => {
    useUiStore.getState().selectClips(["clip-a"], "replace");
    seek(2);

    await handleGlobalShortcut(keyEvent("e"), help);

    const project = useProjectStore.getState().project;
    const rightId = project.tracks
      .find((track) => track.id === "audio-1")
      ?.timelineClips.find((id) => id !== "clip-a" && id !== "clip-b");
    const right = rightId ? project.clips[rightId] : undefined;
    expect(project.clips["clip-a"]?.lengthBeats).toBe(1);
    expect(right?.startBeat).toBe(2);
    expect(right?.lengthBeats).toBe(1);
    if (right?.type === "audio") expect(right.offsetBeats).toBe(1);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
  });

  it("does not intercept shortcuts while an editable control owns the event", async () => {
    useUiStore.getState().selectClips(["clip-a"], "replace");
    const input = document.createElement("input");
    const event = keyEvent("x", { ctrlKey: true });
    Object.defineProperty(event, "target", { configurable: true, value: input });

    expect(await handleGlobalShortcut(event, help)).toBe(false);
    expect(useProjectStore.getState().project.clips["clip-a"]).toBeDefined();
  });

  it("opens help and sets the loop to the selected clip range", async () => {
    useUiStore.getState().selectClips(["clip-a", "clip-b"], "replace");
    await handleGlobalShortcut(keyEvent("l"), help);
    expect(useTransportStore.getState().loop).toEqual({
      enabled: true,
      startBeat: 1,
      endBeat: 6,
    });

    await handleGlobalShortcut(keyEvent("?"), help);
    expect(help.toggleHelp).toHaveBeenCalledOnce();
  });

  it("consumes Space without changing transport during audio recording setup", async () => {
    useRecordingStore.setState({ phase: "countIn" });
    const event = keyEvent(" ");

    expect(await handleGlobalShortcut(event, help)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(useTransportStore.getState().isPlaying).toBe(false);
  });
});
