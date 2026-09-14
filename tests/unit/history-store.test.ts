import { beforeEach, describe, expect, it } from "vitest";
import {
  HISTORY_MEMORY_LIMIT_BYTES,
  useHistoryStore,
} from "@/state/historyStore";
import { useProjectStore } from "@/state/projectStore";
import { makeProject } from "../helpers/makeProject";

describe("history store", () => {
  beforeEach(() => {
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "track-1",
            type: "audio",
            clips: [{ id: "clip-1", type: "audio" }],
          },
        ],
      }),
      projectLoadRevision: 0,
    });
    useHistoryStore.getState().clear();
  });

  it("retains immutable immer references for safe undo and redo", () => {
    const before = useProjectStore.getState().project;
    useHistoryStore.getState().pushBefore("제목 변경");
    useProjectStore.getState().setTitle("Edited");
    const after = useProjectStore.getState().project;

    expect(useHistoryStore.getState().undoStack[0]?.project).toBe(before);
    expect(useHistoryStore.getState().undo()).toBe(true);
    expect(useProjectStore.getState().project).toBe(before);
    expect(useHistoryStore.getState().redo()).toBe(true);
    expect(useProjectStore.getState().project).toBe(after);
  });

  it("records a whole drag group as one undo action", () => {
    const history = useHistoryStore.getState();
    history.beginGroup("클립 이동");
    useProjectStore.getState().moveClip("clip-1", 1);
    useProjectStore.getState().moveClip("clip-1", 2);
    useProjectStore.getState().moveClip("clip-1", 3);
    history.endGroup();

    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
    expect(useHistoryStore.getState().undo()).toBe(true);
    expect(useProjectStore.getState().project.clips["clip-1"]?.startBeat).toBe(0);
  });

  it("drops a no-op group", () => {
    useHistoryStore.getState().beginGroup("클립 이동");
    useHistoryStore.getState().endGroup();
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it("enforces the estimated 40 MB retained-memory budget", () => {
    const project = makeProject({ title: "x".repeat(21 * 1024 * 1024) });
    useProjectStore.setState({ project });
    useHistoryStore.getState().pushBefore("large snapshot");

    const state = useHistoryStore.getState();
    expect(state.memoryBytes).toBeLessThanOrEqual(HISTORY_MEMORY_LIMIT_BYTES);
    expect(state.undoStack).toHaveLength(0);
  });
});
