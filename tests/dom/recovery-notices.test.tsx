import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMissingSamplesStore } from "@/state/missingSamplesStore";
import { useProjectStore } from "@/state/projectStore";
import { useRecoveryNoticeStore } from "@/state/recoveryNoticeStore";
import {
  MigrationRecoveryNotice,
  RecoveryCandidateNotice,
  SampleRecoveryBanner,
  StoragePressureWarning,
} from "@/ui/common/RecoveryNotices";
import { ClipLauncher } from "@/ui/launcher/ClipLauncher";
import { makeProject } from "../helpers/makeProject";

describe("recovery notices", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      value: true,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    useMissingSamplesStore.getState().clear();
    useRecoveryNoticeStore.setState({ migrationIssues: [], recoveryCandidate: null });
    useProjectStore.setState({
      project: makeProject({ clipType: "audio" }),
      projectLoadRevision: 0,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("shows the exact missing-sample browse banner without inline styles", () => {
    useMissingSamplesStore.getState().setMissingSampleIds(["sample-1"]);
    act(() => root.render(<SampleRecoveryBanner />));

    expect(container.textContent).toContain("누락된 샘플 1개 — 찾아보기");
    expect(container.querySelector('input[type="file"]')).not.toBeNull();
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("lists every schema recovery issue with its path and message", () => {
    useRecoveryNoticeStore.getState().setMigrationIssues([
      { path: "clips.bad", message: "손상된 클립을 건너뛰었습니다." },
      { path: "tracks.2", message: "알 수 없는 트랙을 제거했습니다." },
    ]);
    act(() => root.render(<MigrationRecoveryNotice />));

    expect(container.textContent).toContain("유실된 항목 2개");
    expect(container.textContent).toContain("clips.bad");
    expect(container.textContent).toContain("손상된 클립을 건너뛰었습니다.");
    expect(container.textContent).toContain("tracks.2");
  });

  it("restores the selected revision from the abnormal-session prompt", () => {
    const recovered = makeProject({ id: "recovered", title: "Recovered" });
    useRecoveryNoticeStore.getState().setRecoveryCandidate({
      projectId: recovered.id,
      revision: 2,
      snapshotAt: 1_800_000_000_000,
      project: recovered,
      isNewerThanCurrentProject: true,
    });
    act(() => root.render(<RecoveryCandidateNotice />));

    expect(container.textContent).toContain(
      "마지막 세션이 비정상 종료되었습니다. 복구하시겠습니까?",
    );
    const restore = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "복구",
    );
    act(() => restore?.click());
    expect(useProjectStore.getState().project.id).toBe("recovered");
    expect(useRecoveryNoticeStore.getState().recoveryCandidate).toBeNull();
  });

  it("renders the storage warning above eighty percent", async () => {
    vi.stubGlobal("navigator", {
      storage: { estimate: vi.fn(async () => ({ usage: 81, quota: 100 })) },
    });
    await act(async () => {
      root.render(<StoragePressureWarning />);
      await Promise.resolve();
    });

    expect(container.textContent).toContain("저장소 사용량이 80%를 초과했습니다.");
  });

  it("marks a missing launcher clip with a warning icon", () => {
    useProjectStore.setState({
      project: makeProject({
        tracks: [
          {
            id: "audio",
            type: "audio",
            clips: [{ id: "missing-clip", type: "audio", sampleId: "missing-hash" }],
            launcherSlots: ["missing-clip", null, null, null, null, null, null, null],
          },
        ],
      }),
    });
    useMissingSamplesStore.getState().setMissingSampleIds(["missing-hash"]);
    act(() => root.render(<ClipLauncher />));

    expect(container.querySelector('[aria-label="샘플 없음"]')).not.toBeNull();
    expect(container.querySelector('[title*="샘플 없음"]')).not.toBeNull();
  });
});
