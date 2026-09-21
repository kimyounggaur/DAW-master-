import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RECORDING_PREFERENCES_KEY,
  readRecordingPreferences,
  resetRecordingRuntime,
  useRecordingStore,
} from "@/state/recordingStore";

describe("recording preferences store", () => {
  beforeEach(() => {
    resetRecordingRuntime();
    useRecordingStore.setState({
      preferences: {
        monitoring: false,
        manualLatencyMs: 0,
        countInBars: 1,
        forceMetronome: true,
      },
    });
  });

  it("defaults monitoring off and sanitizes damaged persisted preferences", () => {
    expect(readRecordingPreferences(null)).toEqual({
      monitoring: false,
      manualLatencyMs: 0,
      countInBars: 1,
      forceMetronome: true,
    });
    expect(
      readRecordingPreferences({
        getItem: () =>
          JSON.stringify({
            monitoring: true,
            manualLatencyMs: 9_999,
            countInBars: 3,
            forceMetronome: false,
          }),
      }),
    ).toEqual({
      monitoring: true,
      manualLatencyMs: 1_000,
      countInBars: 1,
      forceMetronome: false,
    });
    expect(
      readRecordingPreferences({
        getItem: () => "not-json",
      }),
    ).toEqual({
      monitoring: false,
      manualLatencyMs: 0,
      countInBars: 1,
      forceMetronome: true,
    });
  });

  it("clamps and persists every preference as one typed object", () => {
    const setItem = vi.fn();
    vi.stubGlobal("window", { localStorage: { getItem: vi.fn(), setItem } });
    useRecordingStore.getState().setMonitoring(true);
    useRecordingStore.getState().setManualLatencyMs(-5_000);
    useRecordingStore.getState().setCountInBars(2);
    useRecordingStore.getState().setForceMetronome(false);

    expect(useRecordingStore.getState().preferences).toEqual({
      monitoring: true,
      manualLatencyMs: -1_000,
      countInBars: 2,
      forceMetronome: false,
    });
    expect(setItem).toHaveBeenLastCalledWith(
      RECORDING_PREFERENCES_KEY,
      JSON.stringify(useRecordingStore.getState().preferences),
    );
    vi.unstubAllGlobals();
  });
});
