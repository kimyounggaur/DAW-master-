import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MidiInputController,
  type MidiAccessLike,
  type MidiInputPortLike,
  type MidiInputRuntime,
  type MidiMessageEventLike,
  type RecordedMidiTrack,
} from "@/audio/midi";
import { DEFAULT_MIDI_PREFERENCES, useMidiStore } from "@/state/midiStore";

class FakeMidiInput extends EventTarget implements MidiInputPortLike {
  readonly id: string;
  readonly name: string;
  readonly manufacturer = "Test Devices";
  state: MIDIPortDeviceState = "connected";
  readonly open = vi.fn(async () => undefined);

  constructor(id: string, name = id) {
    super();
    this.id = id;
    this.name = name;
  }

  emit(data: number[], timeStamp = 1_000): void {
    const event = new Event("midimessage") as MidiMessageEventLike;
    Object.defineProperties(event, {
      data: { configurable: true, value: Uint8Array.from(data) },
      timeStamp: { configurable: true, value: timeStamp },
    });
    this.dispatchEvent(event);
  }
}

class FakeMidiAccess extends EventTarget implements MidiAccessLike {
  readonly inputs = new Map<string, MidiInputPortLike>();

  emitStateChange(): void {
    this.dispatchEvent(new Event("statechange"));
  }
}

interface RuntimeHarness {
  runtime: MidiInputRuntime;
  requestAccess: ReturnType<typeof vi.fn>;
  noteOn: ReturnType<typeof vi.fn>;
  noteOff: ReturnType<typeof vi.fn>;
  createMidiClip: ReturnType<typeof vi.fn>;
  beginCaptureCommit: ReturnType<typeof vi.fn>;
  endCaptureCommit: ReturnType<typeof vi.fn>;
  cancelTransportRecording: ReturnType<typeof vi.fn>;
  notifyRecordingCancelled: ReturnType<typeof vi.fn>;
  setArmedTracks: (ids: string[]) => void;
  setBeat: (beat: number) => void;
  setRecordingBeat: (beat: number) => void;
  setContextTime: (time: number | null) => void;
  emitRecording: (recording: boolean) => void;
  emitDiscontinuity: (reason: "bpm" | "seek" | "loop" | "project-load") => void;
}

function makeRuntime(access: FakeMidiAccess, supported = true): RuntimeHarness {
  let armedTracks = ["track-1"];
  let beat = 0;
  let recordingBeat = 0;
  let contextTime: number | null = 5;
  let recordingListener: ((recording: boolean) => void) | null = null;
  let discontinuityListener: ((reason: "bpm" | "seek" | "loop" | "project-load") => void) | null =
    null;
  const requestAccess = vi.fn(async () => access);
  const noteOn = vi.fn(() => true);
  const noteOff = vi.fn();
  const createMidiClip = vi.fn((capture: Readonly<RecordedMidiTrack>) => {
    return `clip-${capture.trackId}`;
  });
  const beginCaptureCommit = vi.fn();
  const endCaptureCommit = vi.fn();
  const cancelTransportRecording = vi.fn();
  const notifyRecordingCancelled = vi.fn();
  return {
    runtime: {
      isSupported: () => supported,
      requestAccess,
      ensureAudio: async () => undefined,
      contextTime: () => contextTime,
      performanceNow: () => 1_000,
      performanceTimeOrigin: () => 1_700_000_000_000,
      positionBeat: () => beat,
      recordingBeat: () => recordingBeat,
      bpm: () => 120,
      armedInstrumentTrackIds: () => [...armedTracks],
      noteOn,
      noteOff,
      createMidiClip,
      recordingActive: () => false,
      subscribeRecording: (listener) => {
        recordingListener = listener;
        return () => {
          recordingListener = null;
        };
      },
      subscribeCaptureDiscontinuity: (listener) => {
        discontinuityListener = listener;
        return () => {
          discontinuityListener = null;
        };
      },
      cancelTransportRecording,
      notifyRecordingCancelled,
      beginCaptureCommit,
      endCaptureCommit,
    },
    requestAccess,
    noteOn,
    noteOff,
    createMidiClip,
    beginCaptureCommit,
    endCaptureCommit,
    cancelTransportRecording,
    notifyRecordingCancelled,
    setArmedTracks: (ids) => {
      armedTracks = ids;
    },
    setBeat: (nextBeat) => {
      beat = nextBeat;
      recordingBeat = nextBeat;
    },
    setRecordingBeat: (nextBeat) => {
      recordingBeat = nextBeat;
    },
    setContextTime: (time) => {
      contextTime = time;
    },
    emitRecording: (recording) => recordingListener?.(recording),
    emitDiscontinuity: (reason) => discontinuityListener?.(reason),
  };
}

async function flushAudioStart(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("MIDI input controller", () => {
  beforeEach(() => {
    useMidiStore.setState({
      ...DEFAULT_MIDI_PREFERENCES,
      capability: "unknown",
      accessStatus: "idle",
      inputs: [],
      errorMessage: null,
    });
  });

  it("requests non-sysex access, enumerates inputs, and applies channel/velocity preferences", async () => {
    const access = new FakeMidiAccess();
    const keyboard = new FakeMidiInput("kbd", "Stage Keyboard");
    access.inputs.set(keyboard.id, keyboard);
    const harness = makeRuntime(access);
    const controller = new MidiInputController(harness.runtime);
    useMidiStore.getState().setChannelFilter(2);
    useMidiStore.getState().setVelocityCurve("hard");

    controller.start();
    await flushAudioStart();
    expect(harness.requestAccess).toHaveBeenCalledWith({ sysex: false });
    expect(useMidiStore.getState().inputs).toEqual([
      {
        id: "kbd",
        name: "Stage Keyboard",
        manufacturer: "Test Devices",
        state: "connected",
      },
    ]);

    keyboard.emit([0x90, 60, 64]);
    keyboard.emit([0x91, 60, 64]);
    await flushAudioStart();
    expect(harness.noteOn).toHaveBeenCalledOnce();
    expect(harness.noteOn).toHaveBeenCalledWith("track-1", 60, (64 / 127) ** 2, 5);
    keyboard.emit([0x91, 60, 0]);
    expect(harness.noteOff).toHaveBeenCalledWith("track-1", 60, 5);
    controller.dispose();
  });

  it("routes overlapping notes independently to every armed instrument track", async () => {
    const access = new FakeMidiAccess();
    const input = new FakeMidiInput("pads");
    access.inputs.set(input.id, input);
    const harness = makeRuntime(access);
    harness.setArmedTracks(["lead", "layer"]);
    const controller = new MidiInputController(harness.runtime);
    controller.start();
    await flushAudioStart();

    input.emit([0x90, 64, 100]);
    input.emit([0x90, 64, 80]);
    await flushAudioStart();
    expect(harness.noteOn).toHaveBeenCalledTimes(4);

    input.emit([0x80, 64, 0]);
    expect(harness.noteOff).toHaveBeenCalledTimes(2);
    input.emit([0x90, 64, 0]);
    expect(harness.noteOff).toHaveBeenCalledTimes(4);
    controller.dispose();
  });

  it("releases a disconnected device and binds it again when it reconnects", async () => {
    const access = new FakeMidiAccess();
    const original = new FakeMidiInput("keys");
    access.inputs.set(original.id, original);
    const harness = makeRuntime(access);
    const controller = new MidiInputController(harness.runtime);
    controller.start();
    await flushAudioStart();

    original.emit([0x90, 60, 100]);
    await flushAudioStart();
    original.state = "disconnected";
    access.emitStateChange();
    expect(harness.noteOff).toHaveBeenCalledOnce();

    const reconnected = new FakeMidiInput("keys");
    access.inputs.set(reconnected.id, reconnected);
    access.emitStateChange();
    reconnected.emit([0x90, 62, 100]);
    await flushAudioStart();
    expect(harness.noteOn).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("listens only to the selected input and safely switches a held note", async () => {
    const access = new FakeMidiAccess();
    const first = new FakeMidiInput("first");
    const second = new FakeMidiInput("second");
    access.inputs.set(first.id, first);
    access.inputs.set(second.id, second);
    const harness = makeRuntime(access);
    useMidiStore.setState({ selectedInputId: "first" });
    const controller = new MidiInputController(harness.runtime);
    controller.start();
    await flushAudioStart();

    first.emit([0x90, 60, 127]);
    second.emit([0x90, 62, 127]);
    await flushAudioStart();
    expect(harness.noteOn).toHaveBeenCalledOnce();
    expect(harness.noteOn).toHaveBeenCalledWith("track-1", 60, 1, 5);

    useMidiStore.getState().setSelectedInputId("second");
    expect(harness.noteOff).toHaveBeenCalledWith("track-1", 60, 5);
    second.emit([0x90, 62, 127]);
    await flushAudioStart();
    expect(harness.noteOn).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("cleans up stuck voices on all-notes-off and disposal", async () => {
    const access = new FakeMidiAccess();
    const input = new FakeMidiInput("keys");
    access.inputs.set(input.id, input);
    const harness = makeRuntime(access);
    const controller = new MidiInputController(harness.runtime);
    controller.start();
    await flushAudioStart();

    input.emit([0x90, 60, 100]);
    input.emit([0x90, 62, 100]);
    await flushAudioStart();
    input.emit([0xb0, 123, 0]);
    expect(harness.noteOff).toHaveBeenCalledTimes(2);

    input.emit([0x90, 65, 100]);
    await flushAudioStart();
    controller.dispose();
    expect(harness.noteOff).toHaveBeenCalledTimes(3);
  });

  it("records one relative MIDI clip per nonempty armed track and closes held notes", async () => {
    const access = new FakeMidiAccess();
    const input = new FakeMidiInput("keys");
    access.inputs.set(input.id, input);
    const harness = makeRuntime(access);
    harness.setArmedTracks(["lead", "layer"]);
    harness.setBeat(4);
    const controller = new MidiInputController(harness.runtime);
    controller.start();
    await flushAudioStart();

    harness.emitRecording(true);
    harness.setBeat(4.5);
    input.emit([0x90, 60, 100]);
    await flushAudioStart();
    harness.setBeat(5.5);
    input.emit([0x80, 60, 0]);
    harness.setBeat(6);
    harness.emitRecording(false);

    expect(harness.createMidiClip).toHaveBeenCalledTimes(2);
    expect(harness.beginCaptureCommit).toHaveBeenCalledOnce();
    expect(harness.endCaptureCommit).toHaveBeenCalledOnce();
    expect(harness.createMidiClip).toHaveBeenNthCalledWith(1, {
      trackId: "lead",
      startBeat: 4,
      lengthBeats: 2,
      notes: [
        {
          pitch: 60,
          startBeat: 0.5,
          lengthBeats: 1,
          velocity: 100 / 127,
        },
      ],
    });

    harness.emitRecording(true);
    harness.setBeat(7);
    input.emit([0x90, 67, 127]);
    await flushAudioStart();
    harness.setBeat(8);
    harness.emitRecording(false);
    expect(harness.createMidiClip).toHaveBeenCalledTimes(4);
    expect(harness.beginCaptureCommit).toHaveBeenCalledTimes(2);
    expect(harness.endCaptureCommit).toHaveBeenCalledTimes(2);
    expect(
      (harness.createMidiClip.mock.calls[2]?.[0] as RecordedMidiTrack).notes[0]?.lengthBeats,
    ).toBe(1);
    controller.dispose();
  });

  it("records unfolded timing across a natural loop wrap", async () => {
    const access = new FakeMidiAccess();
    const input = new FakeMidiInput("keys");
    access.inputs.set(input.id, input);
    const harness = makeRuntime(access);
    harness.setBeat(4);
    harness.setRecordingBeat(12);
    const controller = new MidiInputController(harness.runtime);
    controller.start();
    await flushAudioStart();

    harness.emitRecording(true);
    harness.setBeat(7.5);
    harness.setRecordingBeat(15.5);
    input.emit([0x90, 60, 96]);
    await flushAudioStart();
    harness.setBeat(4.5);
    harness.setRecordingBeat(16.5);
    input.emit([0x80, 60, 0]);
    harness.setBeat(5);
    harness.setRecordingBeat(17);
    harness.emitRecording(false);

    expect(harness.createMidiClip).toHaveBeenCalledWith({
      trackId: "track-1",
      startBeat: 4,
      lengthBeats: 5,
      notes: [
        {
          pitch: 60,
          startBeat: 3.5,
          lengthBeats: 1,
          velocity: 96 / 127,
        },
      ],
    });
    controller.dispose();
  });

  it("cancels a take instead of folding notes when the timeline epoch changes", async () => {
    const access = new FakeMidiAccess();
    const input = new FakeMidiInput("keys");
    access.inputs.set(input.id, input);
    const harness = makeRuntime(access);
    harness.setBeat(4);
    harness.setRecordingBeat(12);
    const controller = new MidiInputController(harness.runtime);
    controller.start();
    await flushAudioStart();

    harness.emitRecording(true);
    input.emit([0x90, 60, 100]);
    await flushAudioStart();
    harness.emitDiscontinuity("seek");
    harness.emitRecording(false);

    expect(harness.createMidiClip).not.toHaveBeenCalled();
    expect(harness.cancelTransportRecording).toHaveBeenCalledOnce();
    expect(harness.notifyRecordingCancelled).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("keeps the computer keyboard capability when hardware Web MIDI is unavailable", () => {
    const access = new FakeMidiAccess();
    const harness = makeRuntime(access, false);
    const controller = new MidiInputController(harness.runtime);
    controller.start();

    expect(useMidiStore.getState().capability).toBe("unsupported");
    expect(useMidiStore.getState().accessStatus).toBe("unsupported");
    expect(harness.requestAccess).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("falls back to the current timeline position before AudioContext exists", async () => {
    const access = new FakeMidiAccess();
    const input = new FakeMidiInput("keys");
    access.inputs.set(input.id, input);
    const harness = makeRuntime(access);
    harness.setContextTime(null);
    harness.setBeat(12);
    const controller = new MidiInputController(harness.runtime);
    controller.start();
    await flushAudioStart();
    controller.beginRecording();
    input.emit([0x90, 72, 127], Number.NaN);
    harness.setBeat(13);
    input.emit([0x80, 72, 0], Number.NaN);
    controller.stopRecording(13);

    const capture = harness.createMidiClip.mock.calls[0]?.[0] as RecordedMidiTrack;
    expect(capture.startBeat).toBe(12);
    expect(capture.notes[0]).toMatchObject({ startBeat: 0, lengthBeats: 1 });
    controller.dispose();
  });
});
