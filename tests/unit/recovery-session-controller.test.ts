import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeProject } from "../helpers/makeProject";

const recovery = vi.hoisted(() => ({
  findRecoveryCandidate: vi.fn(),
  startRecoverySession: vi.fn(),
  startRevisionSnapshots: vi.fn(),
}));
const notice = vi.hoisted(() => ({
  setRecoveryCandidate: vi.fn(),
}));

vi.mock("@/storage/recovery", () => recovery);
vi.mock("@/state/recoveryNoticeStore", () => ({
  useRecoveryNoticeStore: { getState: () => notice },
}));

import { installRecoverySessionController } from "@/storage/recoverySessionController";
import { useProjectStore } from "@/state/projectStore";

describe("recovery session controller", () => {
  beforeEach(() => {
    recovery.findRecoveryCandidate.mockReset().mockResolvedValue(null);
    recovery.startRecoverySession.mockReset();
    recovery.startRevisionSnapshots.mockReset();
    notice.setRecoveryCandidate.mockReset();
    useProjectStore.setState({
      project: makeProject({ id: "first" }),
      projectLoadRevision: 0,
    });
  });

  it("rotates clean markers and revision loops when the project identity changes", () => {
    const firstDispose = vi.fn();
    const secondDispose = vi.fn();
    const firstStopSnapshots = vi.fn();
    const secondStopSnapshots = vi.fn();
    recovery.startRecoverySession
      .mockReturnValueOnce({ previousSession: null, dispose: firstDispose })
      .mockReturnValueOnce({ previousSession: null, dispose: secondDispose });
    recovery.startRevisionSnapshots
      .mockReturnValueOnce(firstStopSnapshots)
      .mockReturnValueOnce(secondStopSnapshots);

    const dispose = installRecoverySessionController();
    useProjectStore.getState().loadProject(makeProject({ id: "second" }));

    expect(recovery.startRecoverySession.mock.calls.map((call) => call[0])).toEqual([
      "first",
      "second",
    ]);
    expect(firstStopSnapshots).toHaveBeenCalledOnce();
    expect(firstDispose).toHaveBeenCalledOnce();

    dispose();
    expect(secondStopSnapshots).toHaveBeenCalledOnce();
    expect(secondDispose).toHaveBeenCalledOnce();
  });

  it("keeps one marker for undo-style replacements with the same project id", () => {
    const disposeSession = vi.fn();
    recovery.startRecoverySession.mockReturnValue({
      previousSession: null,
      dispose: disposeSession,
    });
    recovery.startRevisionSnapshots.mockReturnValue(vi.fn());

    const dispose = installRecoverySessionController();
    useProjectStore.getState().loadProject(makeProject({ id: "first", title: "Undo" }));

    expect(recovery.startRecoverySession).toHaveBeenCalledOnce();
    expect(disposeSession).not.toHaveBeenCalled();
    dispose();
  });
});
