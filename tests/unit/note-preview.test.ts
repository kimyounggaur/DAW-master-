import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeAudioContext, type FakeAudioContext } from "../helpers/fakeAudioContext";

const mocks = vi.hoisted(() => ({
  context: null as AudioContext | null,
  trackInput: null as GainNode | null,
  init: vi.fn<() => Promise<void>>(),
  registerVoice: vi.fn(),
  stop: vi.fn(),
  abort: vi.fn(),
}));

vi.mock("@/audio/engine", () => ({
  engine: {
    get ctx() {
      return mocks.context;
    },
    init: mocks.init,
  },
}));

vi.mock("@/audio/tracks/trackGraph", () => ({
  getOrCreateTrackNode: () => mocks.trackInput ? { input: mocks.trackInput } : null,
}));

vi.mock("@/audio/voiceManager", () => ({
  registerVoice: mocks.registerVoice,
}));

import { MAX_PREVIEW_MS, startNotePreview } from "@/ui/pianoRoll/notePreview";

describe("piano note preview", () => {
  let fakeContext: FakeAudioContext;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    fakeContext = createFakeAudioContext();
    mocks.context = fakeContext.asAudioContext();
    mocks.trackInput = fakeContext.createGain();
    mocks.init.mockResolvedValue();
    mocks.registerVoice.mockReturnValue({
      stop: mocks.stop,
      abort: mocks.abort,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    mocks.context = null;
    mocks.trackInput = null;
  });

  it("registers the audition oscillator as a preview voice", async () => {
    const preview = await startNotePreview("track-1", 69, 0.8);

    expect(preview).not.toBeNull();
    expect(fakeContext.oscillators[0]?.frequency.value).toBe(440);
    expect(fakeContext.oscillators[0]?.startCalls).toEqual([{ when: 0 }]);
    expect(mocks.registerVoice).toHaveBeenCalledWith(expect.objectContaining({
      owner: { kind: "preview", trackId: "track-1", id: "piano-69" },
      endsAt: Number.POSITIVE_INFINITY,
    }));
  });

  it("stops at the 150ms safety cap or immediately on release", async () => {
    const timed = await startNotePreview("track-1", 60);
    vi.advanceTimersByTime(MAX_PREVIEW_MS);
    expect(mocks.stop).toHaveBeenCalledWith(8);

    mocks.stop.mockClear();
    const released = await startNotePreview("track-1", 62);
    released?.stop();
    released?.stop();
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(mocks.stop).toHaveBeenCalledWith(8);
    timed?.stop();
  });
});

