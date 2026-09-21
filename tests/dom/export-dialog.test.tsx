import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@/model/project";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore } from "@/state/uiStore";
import { ExportDialog } from "@/ui/common/ExportDialog";
import { TopBar } from "@/ui/layout/TopBar";
import { makeProject } from "../helpers/makeProject";

const exportMocks = vi.hoisted(() => ({
  mixdown: vi.fn(),
  stems: vi.fn(),
}));

vi.mock("@/audio/render/stems", () => ({
  exportableStemTracks: (project: Project) =>
    project.tracks.filter(
      (track) => track.type !== "bus" && track.type !== "master" && track.name !== "Metronome",
    ),
  renderMixdownWav: exportMocks.mixdown,
  renderStemZip: exportMocks.stems,
  sanitizeExportFilename: (value: string) =>
    value.replace(/[/:?]/g, "_").trim() || "flowdaw-export",
}));

const cleanAnalysis = {
  samplePeak: 0.5,
  samplePeakDb: -6,
  truePeak: 0.7,
  truePeakDb: -3,
  truePeakClips: false,
};

describe("audio export UI", () => {
  let container: HTMLDivElement;
  let root: Root;
  let createObjectUrl: ReturnType<typeof vi.fn>;
  let revokeObjectUrl: ReturnType<typeof vi.fn>;
  let originalCreateObjectUrl: PropertyDescriptor | undefined;
  let originalRevokeObjectUrl: PropertyDescriptor | undefined;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      configurable: true,
      value: true,
    });
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    useProjectStore.setState({
      project: makeProject({ title: "My Session", clipType: "midi" }),
    });
    useUiStore.setState({
      selectedClipIds: new Set(["track-1-clip-1"]),
      toast: null,
    });
    useTransportStore.setState({
      loop: { enabled: true, startBeat: 4, endBeat: 12 },
    });
    exportMocks.mixdown.mockReset();
    exportMocks.stems.mockReset();
    exportMocks.mixdown.mockImplementation(async (_project, options) => {
      options.onProgress?.({ phase: "rendering", fraction: 0.5 });
      options.onProgress?.({ phase: "encoding", fraction: 1 });
      return {
        blob: new Blob(["wav"], { type: "audio/wav" }),
        analysis: cleanAnalysis,
        appliedGain: 1,
      };
    });
    createObjectUrl = vi.fn(() => "blob:flowdaw-export");
    revokeObjectUrl = vi.fn();
    originalCreateObjectUrl = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectUrl,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectUrl,
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalCreateObjectUrl) {
      Object.defineProperty(URL, "createObjectURL", originalCreateObjectUrl);
    } else {
      Reflect.deleteProperty(URL, "createObjectURL");
    }
    if (originalRevokeObjectUrl) {
      Object.defineProperty(URL, "revokeObjectURL", originalRevokeObjectUrl);
    } else {
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it("renders every export choice without inline styles", () => {
    act(() => root.render(<ExportDialog open onClose={vi.fn()} />));

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.textContent).toContain("16-bit PCM");
    expect(container.textContent).toContain("24-bit PCM");
    expect(container.textContent).toContain("32-bit Float");
    expect(container.textContent).toContain("선택 클립 (1)");
    expect(container.textContent).toContain("트랙별 스템 ZIP");
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("closes when the backdrop receives a pointer interaction", () => {
    const onClose = vi.fn();
    act(() => root.render(<ExportDialog open onClose={onClose} />));
    const backdrop = container.firstElementChild;

    act(() =>
      backdrop?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          pointerType: "touch",
        }),
      ),
    );

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("passes range and codec options, downloads, then revokes the object URL", async () => {
    act(() => root.render(<ExportDialog open onClose={vi.fn()} />));
    const selects = [...container.querySelectorAll("select")];
    const rangeSelect = selects.find((select) => select.textContent.includes("선택 클립"));
    expect(rangeSelect).toBeDefined();
    act(() => {
      if (!rangeSelect) return;
      rangeSelect.value = "selection";
      rangeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const submit = [...container.querySelectorAll("button")].find((button) =>
      button.textContent.includes("WAV 내보내기"),
    );

    await act(async () => {
      submit?.click();
      await Promise.resolve();
    });

    expect(exportMocks.mixdown).toHaveBeenCalledTimes(1);
    const options = exportMocks.mixdown.mock.calls[0]?.[1];
    expect(options).toMatchObject({
      bitDepth: 16,
      sampleRate: 48_000,
      numChannels: 2,
      normalize: "off",
      dither: true,
      tailSeconds: null,
      range: {
        mode: "selection",
        selectedClipIds: ["track-1-clip-1"],
      },
    });
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("My Session.wav 완료");
    act(() => vi.advanceTimersByTime(0));
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:flowdaw-export");
  });

  it("connects the top-bar export button through a React callback", () => {
    const onExport = vi.fn();
    act(() => root.render(<TopBar onExport={onExport} />));
    const button = container.querySelector<HTMLButtonElement>('[aria-label="오디오 내보내기"]');
    act(() => button?.click());
    expect(onExport).toHaveBeenCalledOnce();
    expect(button?.id).toBe("");
  });
});
