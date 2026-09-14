import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MissingSampleDependencies } from "@/storage/missingSamples";
import {
  buildSampleReferenceUpdates,
  findMissingSampleIds,
  inspectRelinkFile,
  persistRelinkCandidate,
  referencedSampleIds,
} from "@/storage/missingSamples";
import { useMissingSamplesStore } from "@/state/missingSamplesStore";
import { useProjectStore } from "@/state/projectStore";
import { useHistoryStore } from "@/state/historyStore";
import { makeProject } from "../helpers/makeProject";

function projectWithSamples() {
  return makeProject({
    tracks: [
      {
        id: "audio",
        type: "audio",
        clips: [
          { id: "clip-a", type: "audio", sampleId: "hash-a" },
          { id: "clip-a-copy", type: "audio", sampleId: "hash-a" },
          { id: "clip-b", type: "audio", sampleId: "hash-b" },
        ],
      },
      { id: "midi", type: "instrument", clips: [{ type: "midi" }] },
    ],
  });
}

function dependencies(
  patch: Partial<MissingSampleDependencies> = {},
): MissingSampleDependencies {
  return {
    sampleExists: vi.fn(async () => false),
    hashFile: vi.fn(async (file) => (file as File).name),
    storeFile: vi.fn(async (_file, name) => name),
    ...patch,
  };
}

describe("missing sample recovery", () => {
  beforeEach(() => {
    useProjectStore.setState({ project: projectWithSamples(), projectLoadRevision: 0 });
    useMissingSamplesStore.getState().clear();
    useHistoryStore.getState().clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("deduplicates references and checks OPFS presence in parallel", async () => {
    const project = projectWithSamples();
    const exists = vi.fn(async (sampleId: string) => sampleId === "hash-a");
    const deps = dependencies({ sampleExists: exists });

    expect(referencedSampleIds(project)).toEqual(["hash-a", "hash-b"]);
    await expect(findMissingSampleIds(project, deps)).resolves.toEqual(
      new Set(["hash-b"]),
    );
    expect(exists).toHaveBeenCalledTimes(2);
  });

  it("keeps a hash mismatch side-effect free until manual consent", async () => {
    const file = new File(["different"], "actual-hash", { type: "audio/wav" });
    const deps = dependencies();
    const candidate = await inspectRelinkFile("expected-hash", file, deps);

    expect(candidate).toMatchObject({
      expectedSampleId: "expected-hash",
      actualSampleId: "actual-hash",
      matches: false,
    });
    await expect(persistRelinkCandidate(candidate, false, deps)).resolves.toEqual({
      status: "mismatch",
      candidate,
    });
    expect(deps.storeFile).not.toHaveBeenCalled();

    await expect(persistRelinkCandidate(candidate, true, deps)).resolves.toEqual({
      status: "linked",
      expectedSampleId: "expected-hash",
      storedSampleId: "actual-hash",
      manual: true,
    });
    expect(deps.storeFile).toHaveBeenCalledOnce();
  });

  it("auto-links exact files and manually rewrites every matching clip reference", async () => {
    const exactDeps = dependencies();
    useMissingSamplesStore.getState().setMissingSampleIds(["hash-a", "hash-b"]);

    await useMissingSamplesStore
      .getState()
      .relinkFiles([new File(["a"], "hash-a")], exactDeps);

    expect(useMissingSamplesStore.getState().missingSampleIds).toEqual(
      new Set(["hash-b"]),
    );
    expect(useProjectStore.getState().project.clips["clip-a"]).toMatchObject({
      sampleId: "hash-a",
    });

    const mismatchDeps = dependencies({
      hashFile: vi.fn(async () => "replacement-hash"),
      storeFile: vi.fn(async () => "replacement-hash"),
    });
    await useMissingSamplesStore
      .getState()
      .relinkFiles([new File(["b"], "replacement.wav")], mismatchDeps);
    expect(mismatchDeps.storeFile).not.toHaveBeenCalled();
    expect(useMissingSamplesStore.getState().pendingMismatch).toMatchObject({
      expectedSampleId: "hash-b",
      actualSampleId: "replacement-hash",
    });

    await useMissingSamplesStore.getState().confirmManualRelink(mismatchDeps);

    expect(useProjectStore.getState().project.clips["clip-b"]).toMatchObject({
      sampleId: "replacement-hash",
    });
    expect(useMissingSamplesStore.getState().missingSampleIds.size).toBe(0);
    expect(useHistoryStore.getState().undoStack.at(-1)?.label).toBe(
      "누락 샘플 수동 연결",
    );
  });

  it("builds updates for every clip sharing one missing sample", () => {
    expect(buildSampleReferenceUpdates(projectWithSamples(), "hash-a", "new-hash")).toEqual([
      { clipId: "clip-a", replacementSampleId: "new-hash" },
      { clipId: "clip-a-copy", replacementSampleId: "new-hash" },
    ]);
  });

  it("ignores a stale asynchronous project scan", async () => {
    let resolveFirst = (_exists: boolean): void => undefined;
    const firstDeps = dependencies({
      sampleExists: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          }),
      ),
    });
    const secondDeps = dependencies({ sampleExists: vi.fn(async () => true) });
    const first = useMissingSamplesStore
      .getState()
      .scanProject(makeProject({ clipType: "audio" }), firstDeps);
    await useMissingSamplesStore
      .getState()
      .scanProject(makeProject({ clipType: "audio" }), secondDeps);
    resolveFirst(false);
    await first;

    expect(useMissingSamplesStore.getState().missingSampleIds.size).toBe(0);
    expect(useMissingSamplesStore.getState().checking).toBe(false);
  });
});
