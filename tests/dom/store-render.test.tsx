import { Profiler, act, type ProfilerOnRenderCallback } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import { TopBar } from "@/ui/layout/TopBar";
import { makeProject } from "../helpers/makeProject";

describe("TopBar render isolation", () => {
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
    useProjectStore.setState({ project: makeProject({ bpm: 120 }) });
    useTransportStore.setState({
      isPlaying: false,
      isRecording: false,
      positionBeats: 0,
      loop: { enabled: false, startBeat: 0, endBeat: 16 },
      metronomeOn: false,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  });

  it.fails("known bug: position updates do not re-render the whole TopBar", () => {
    let commitCount = 0;
    const onRender: ProfilerOnRenderCallback = () => {
      commitCount += 1;
    };
    act(() => {
      root.render(
        <Profiler id="top-bar" onRender={onRender}>
          <TopBar />
        </Profiler>,
      );
    });
    expect(commitCount).toBe(1);

    act(() => useTransportStore.getState().setPosition(1));

    expect(commitCount).toBe(1);
  });
});
