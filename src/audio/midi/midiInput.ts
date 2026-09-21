import { engine } from "@/audio/engine";
import { getInstrument, getOrCreateInstrument } from "@/audio/instruments/hosting";
import {
  getPositionBeats,
  subscribePositionDiscontinuity,
  type PositionDiscontinuity,
} from "@/audio/positionBus";
import { getRawSchedulerBeat } from "@/audio/scheduler";
import { newId } from "@/lib/id";
import { t } from "@/i18n";
import type { Note } from "@/model/note";
import { useProjectStore } from "@/state/projectStore";
import { useHistoryStore } from "@/state/historyStore";
import {
  useMidiStore,
  type MidiCapability,
  type MidiChannelFilter,
  type MidiInputDevice,
  type MidiVelocityCurve,
} from "@/state/midiStore";
import { useTransportStore } from "@/state/transportStore";
import { useUiStore } from "@/state/uiStore";
import {
  COMPUTER_KEYBOARD_CHANNEL,
  COMPUTER_KEYBOARD_INPUT_ID,
  COMPUTER_KEYBOARD_VELOCITY,
  computerKeyboardPitch,
  shouldHandleComputerKeyDown,
} from "./computerKeyboard";
import {
  applyVelocityCurve,
  channelMatchesFilter,
  parseMidiNoteMessage,
  type MidiNoteMessage,
} from "./message";
import { MidiRecordingSession, type RecordedMidiTrack } from "./recording";
import {
  midiTimestampToBeat,
  midiTimestampToContextTime,
  type MidiTimestampSnapshot,
} from "./timestamp";

type Cleanup = () => void;

export interface MidiMessageEventLike extends Event {
  readonly data: ArrayLike<number>;
}

export interface MidiInputPortLike {
  readonly id: string;
  readonly name?: string | null;
  readonly manufacturer?: string | null;
  readonly state?: MIDIPortDeviceState;
  addEventListener(type: "midimessage", listener: EventListener): void;
  removeEventListener(type: "midimessage", listener: EventListener): void;
  open?: () => Promise<unknown>;
}

export interface MidiAccessLike {
  readonly inputs: ReadonlyMap<string, MidiInputPortLike> | MIDIInputMap;
  addEventListener(type: "statechange", listener: EventListener): void;
  removeEventListener(type: "statechange", listener: EventListener): void;
}

export interface MidiInputRuntime {
  isSupported: () => boolean;
  requestAccess: (options: MIDIOptions) => Promise<MidiAccessLike>;
  ensureAudio: () => Promise<void>;
  contextTime: () => number | null;
  performanceNow: () => number;
  performanceTimeOrigin: () => number | undefined;
  positionBeat: () => number;
  /** Monotonic beat coordinate used only while capturing across loop wraps. */
  recordingBeat?: (contextTime?: number) => number;
  bpm: () => number;
  armedInstrumentTrackIds: () => string[];
  noteOn: (trackId: string, pitch: number, velocity: number, when: number) => boolean;
  noteOff: (trackId: string, pitch: number, when: number) => void;
  createMidiClip: (capture: Readonly<RecordedMidiTrack>) => string | null;
  recordingActive: () => boolean;
  subscribeRecording: (listener: (recording: boolean) => void) => Cleanup;
  subscribeCaptureDiscontinuity?: (listener: (reason: PositionDiscontinuity) => void) => Cleanup;
  cancelTransportRecording?: () => void;
  notifyRecordingCancelled?: () => void;
  beginCaptureCommit?: () => void;
  endCaptureCommit?: () => void;
  windowTarget?: Window;
  documentTarget?: Document;
}

interface ActiveMidiNote {
  readonly id: string;
  readonly inputId: string;
  readonly channel: number;
  readonly pitch: number;
  readonly trackId: string;
  readonly requestedContextTime: number | null;
  released: boolean;
  sounding: boolean;
  recordingSession: MidiRecordingSession | null;
}

function defaultMidiRuntime(): MidiInputRuntime {
  const browserNavigator = typeof navigator === "undefined" ? null : navigator;
  let ownsHistoryGroup = false;
  const runtime: MidiInputRuntime = {
    isSupported: () => typeof browserNavigator?.requestMIDIAccess === "function",
    requestAccess: (options) => {
      if (!browserNavigator?.requestMIDIAccess) {
        return Promise.reject(new Error("Web MIDI API is not supported"));
      }
      return browserNavigator.requestMIDIAccess(options);
    },
    ensureAudio: () => engine.init(),
    contextTime: () => engine.ctx?.currentTime ?? null,
    performanceNow: () => (typeof performance === "undefined" ? Date.now() : performance.now()),
    performanceTimeOrigin: () =>
      typeof performance === "undefined" ? undefined : performance.timeOrigin,
    positionBeat: getPositionBeats,
    recordingBeat: (contextTime) => getRawSchedulerBeat(contextTime),
    bpm: () => useProjectStore.getState().project.meta.bpm,
    armedInstrumentTrackIds: () =>
      useProjectStore
        .getState()
        .project.tracks.filter((track) => track.type === "instrument" && track.mixer.armed)
        .map((track) => track.id),
    noteOn: (trackId, pitch, velocity, when) => {
      const instrument = getOrCreateInstrument(trackId);
      if (!instrument || instrument.kind !== "simpleSynth") return false;
      instrument.impl.noteOn(pitch, velocity, when);
      return true;
    },
    noteOff: (trackId, pitch, when) => {
      const instrument = getInstrument(trackId);
      if (instrument?.kind === "simpleSynth") instrument.impl.noteOff(pitch, when);
    },
    createMidiClip: (capture) => {
      const projectState = useProjectStore.getState();
      const track = projectState.project.tracks.find(
        (candidate) => candidate.id === capture.trackId,
      );
      if (!track || track.type !== "instrument" || capture.notes.length === 0) return null;
      const notes: Note[] = capture.notes.map((note) => ({ ...note, id: newId() }));
      return projectState.addClip(capture.trackId, "midi", capture.startBeat, capture.lengthBeats, {
        name: t("midi.recordingClipName", { trackName: track.name }),
        notes,
      });
    },
    recordingActive: () => useTransportStore.getState().isRecording,
    subscribeRecording: (listener) =>
      useTransportStore.subscribe((state, previous) => {
        if (state.isRecording !== previous.isRecording) listener(state.isRecording);
      }),
    subscribeCaptureDiscontinuity: (listener) =>
      subscribePositionDiscontinuity((event) => {
        if (
          event.reason === "bpm" ||
          event.reason === "seek" ||
          event.reason === "loop" ||
          event.reason === "project-load"
        ) {
          listener(event.reason);
        }
      }),
    cancelTransportRecording: () => useTransportStore.getState().setRecording(false),
    notifyRecordingCancelled: () =>
      useUiStore.getState().showToast(t("midi.recordingCancelledTimelineChange"), "error"),
    beginCaptureCommit: () => {
      if (useHistoryStore.getState().groupActive) return;
      ownsHistoryGroup = true;
      useHistoryStore.getState().beginGroup(t("transport.record"));
    },
    endCaptureCommit: () => {
      if (!ownsHistoryGroup) return;
      ownsHistoryGroup = false;
      useHistoryStore.getState().endGroup();
    },
  };
  if (typeof window !== "undefined") runtime.windowTarget = window;
  if (typeof document !== "undefined") runtime.documentTarget = document;
  return runtime;
}

function accessErrorStatus(error: unknown): "denied" | "error" {
  if (
    typeof DOMException !== "undefined" &&
    error instanceof DOMException &&
    (error.name === "NotAllowedError" || error.name === "SecurityError")
  ) {
    return "denied";
  }
  return "error";
}

function accessErrorMessage(status: "denied" | "error"): string {
  return status === "denied" ? t("midi.accessDenied") : t("midi.connectionFailed");
}

function summarizeInput(input: MidiInputPortLike): MidiInputDevice {
  return {
    id: input.id,
    name: input.name?.trim() || t("midi.unnamedInput"),
    manufacturer: input.manufacturer?.trim() || "",
    state: input.state === "disconnected" ? "disconnected" : "connected",
  };
}

function portValues(access: MidiAccessLike): MidiInputPortLike[] {
  return Array.from(access.inputs.values()) as MidiInputPortLike[];
}

let activeNoteCounter = 0;

export class MidiInputController {
  private readonly runtime: MidiInputRuntime;
  private access: MidiAccessLike | null = null;
  private disposed = false;
  private started = false;
  private recording: MidiRecordingSession | null = null;
  private readonly activeNotes = new Map<string, ActiveMidiNote[]>();
  private readonly boundInputs = new Map<
    string,
    { input: MidiInputPortLike; listener: EventListener }
  >();
  private readonly heldComputerCodes = new Set<string>();
  private removeStoreSubscription: Cleanup | null = null;
  private removeRecordingSubscription: Cleanup | null = null;
  private removeCaptureDiscontinuitySubscription: Cleanup | null = null;
  private readonly onAccessStateChange: EventListener = () => this.refreshInputs();
  private readonly onWindowBlur = (): void => this.allNotesOff();
  private readonly onVisibilityChange = (): void => {
    if (this.runtime.documentTarget?.visibilityState === "hidden") this.allNotesOff();
  };
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!useMidiStore.getState().computerKeyboardEnabled) return;
    const physicalKey = event.code || event.key.toLowerCase();
    if (!shouldHandleComputerKeyDown(event) || this.heldComputerCodes.has(physicalKey)) return;
    const pitch = computerKeyboardPitch(event.code, event.key);
    if (pitch === null) return;
    this.heldComputerCodes.add(physicalKey);
    event.preventDefault();
    this.handleNoteMessage(
      COMPUTER_KEYBOARD_INPUT_ID,
      {
        kind: "noteOn",
        channel: COMPUTER_KEYBOARD_CHANNEL,
        pitch,
        velocity: COMPUTER_KEYBOARD_VELOCITY,
      },
      event.timeStamp,
    );
  };
  private readonly onKeyUp = (event: KeyboardEvent): void => {
    const physicalKey = event.code || event.key.toLowerCase();
    const pitch = computerKeyboardPitch(event.code, event.key);
    if (pitch === null || !this.heldComputerCodes.delete(physicalKey)) return;
    event.preventDefault();
    this.handleNoteMessage(
      COMPUTER_KEYBOARD_INPUT_ID,
      {
        kind: "noteOff",
        channel: COMPUTER_KEYBOARD_CHANNEL,
        pitch,
        velocity: 0,
      },
      event.timeStamp,
    );
  };

  constructor(runtime: MidiInputRuntime = defaultMidiRuntime()) {
    this.runtime = runtime;
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    const supported = getMidiCapability(this.runtime);
    useMidiStore.getState().setCapability(supported);
    this.attachLifecycleListeners();
    this.removeStoreSubscription = useMidiStore.subscribe((state, previous) => {
      if (state.selectedInputId !== previous.selectedInputId) {
        this.reconcileInputBindings();
      }
      if (previous.computerKeyboardEnabled && !state.computerKeyboardEnabled) {
        this.allNotesOff(COMPUTER_KEYBOARD_INPUT_ID);
        this.heldComputerCodes.clear();
      }
    });
    this.removeRecordingSubscription = this.runtime.subscribeRecording((recording) => {
      if (recording) this.beginRecording();
      else this.stopRecording();
    });
    this.removeCaptureDiscontinuitySubscription =
      this.runtime.subscribeCaptureDiscontinuity?.(() => {
        if (!this.cancelRecordingCapture()) return;
        this.runtime.cancelTransportRecording?.();
        this.runtime.notifyRecordingCancelled?.();
      }) ?? null;
    if (this.runtime.recordingActive()) this.beginRecording();

    if (supported === "unsupported") {
      useMidiStore.getState().setAccessStatus("unsupported");
      return;
    }
    useMidiStore.getState().setAccessStatus("requesting");
    void this.requestAccess();
  }

  private attachLifecycleListeners(): void {
    this.runtime.windowTarget?.addEventListener("blur", this.onWindowBlur);
    this.runtime.windowTarget?.addEventListener("keydown", this.onKeyDown);
    this.runtime.windowTarget?.addEventListener("keyup", this.onKeyUp);
    this.runtime.documentTarget?.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  private detachLifecycleListeners(): void {
    this.runtime.windowTarget?.removeEventListener("blur", this.onWindowBlur);
    this.runtime.windowTarget?.removeEventListener("keydown", this.onKeyDown);
    this.runtime.windowTarget?.removeEventListener("keyup", this.onKeyUp);
    this.runtime.documentTarget?.removeEventListener("visibilitychange", this.onVisibilityChange);
  }

  private async requestAccess(): Promise<void> {
    try {
      const access = await this.runtime.requestAccess({ sysex: false });
      if (this.disposed) return;
      this.access = access;
      access.addEventListener("statechange", this.onAccessStateChange);
      this.refreshInputs();
      useMidiStore.getState().setAccessStatus("ready");
    } catch (error) {
      if (this.disposed) return;
      const status = accessErrorStatus(error);
      useMidiStore.getState().setAccessStatus(status, accessErrorMessage(status));
    }
  }

  private refreshInputs(): void {
    if (!this.access || this.disposed) return;
    const inputs = portValues(this.access);
    useMidiStore
      .getState()
      .setInputs(inputs.map(summarizeInput).sort((a, b) => a.name.localeCompare(b.name)));
    this.reconcileInputBindings(inputs);
  }

  private reconcileInputBindings(knownInputs = this.access ? portValues(this.access) : []): void {
    const selectedInputId = useMidiStore.getState().selectedInputId;
    const desired = new Map(
      knownInputs
        .filter(
          (input) =>
            input.state !== "disconnected" &&
            (selectedInputId === null || input.id === selectedInputId),
        )
        .map((input) => [input.id, input]),
    );

    for (const [inputId, binding] of this.boundInputs) {
      if (desired.get(inputId) === binding.input) continue;
      binding.input.removeEventListener("midimessage", binding.listener);
      this.boundInputs.delete(inputId);
      this.allNotesOff(inputId);
    }

    for (const [inputId, input] of desired) {
      if (this.boundInputs.has(inputId)) continue;
      const listener: EventListener = (event) => {
        const messageEvent = event as MidiMessageEventLike;
        this.handleMidiData(inputId, messageEvent.data, messageEvent.timeStamp);
      };
      input.addEventListener("midimessage", listener);
      this.boundInputs.set(inputId, { input, listener });
      void input.open?.().catch(() => undefined);
    }
  }

  handleMidiData(inputId: string, data: ArrayLike<number>, timestamp: number): void {
    const message = parseMidiNoteMessage(data);
    if (message) {
      this.handleNoteMessage(inputId, message, timestamp);
      return;
    }

    const status = data[0] ?? 0;
    const controller = data[1] ?? -1;
    const channel = (status & 0x0f) + 1;
    if (
      (status & 0xf0) === 0xb0 &&
      (controller === 120 || controller === 123) &&
      channelMatchesFilter(channel, useMidiStore.getState().channelFilter)
    ) {
      this.allNotesOff(inputId, channel);
    }
  }

  handleNoteMessage(inputId: string, message: MidiNoteMessage, timestamp: number): void {
    const filter = useMidiStore.getState().channelFilter;
    if (message.kind === "noteOn") {
      if (
        inputId !== COMPUTER_KEYBOARD_INPUT_ID &&
        !channelMatchesFilter(message.channel, filter)
      ) {
        return;
      }
      this.startNote(inputId, message, timestamp);
      return;
    }
    // Release already-started notes even if the user changed the filter while
    // holding a key; otherwise a preference change could leave a stuck voice.
    this.releaseNotes(inputId, message.channel, message.pitch, timestamp);
  }

  private timing(timestamp: number): {
    contextTime: number | null;
    beat: number;
    recordingBeat: number;
  } {
    const contextTime = this.runtime.contextTime();
    if (contextTime === null) {
      const beat = Math.max(0, this.runtime.positionBeat());
      return { contextTime: null, beat, recordingBeat: beat };
    }
    const snapshot: MidiTimestampSnapshot = {
      contextTime,
      performanceNow: this.runtime.performanceNow(),
    };
    const timeOrigin = this.runtime.performanceTimeOrigin();
    if (timeOrigin !== undefined) snapshot.performanceTimeOrigin = timeOrigin;
    const eventContextTime = midiTimestampToContextTime(timestamp, snapshot);
    const beat = midiTimestampToBeat(
      timestamp,
      snapshot,
      this.runtime.positionBeat(),
      this.runtime.bpm(),
    );
    return {
      contextTime: eventContextTime,
      beat,
      recordingBeat: this.runtime.recordingBeat?.(eventContextTime) ?? beat,
    };
  }

  private startNote(inputId: string, message: MidiNoteMessage, timestamp: number): void {
    const timing = this.timing(timestamp);
    const velocity = applyVelocityCurve(message.velocity, useMidiStore.getState().velocityCurve);
    const recording = this.recording;
    for (const trackId of this.runtime.armedInstrumentTrackIds()) {
      const id = `midi-live-${++activeNoteCounter}`;
      const active: ActiveMidiNote = {
        id,
        inputId,
        channel: message.channel,
        pitch: message.pitch,
        trackId,
        requestedContextTime: timing.contextTime,
        released: false,
        sounding: false,
        recordingSession: recording,
      };
      const key = this.noteKey(active);
      const queue = this.activeNotes.get(key) ?? [];
      queue.push(active);
      this.activeNotes.set(key, queue);
      recording?.noteOn(
        id,
        trackId,
        message.pitch,
        velocity,
        timing.recordingBeat,
        timing.contextTime,
      );
      void this.soundNote(active, velocity);
    }
  }

  private async soundNote(active: ActiveMidiNote, velocity: number): Promise<void> {
    try {
      await this.runtime.ensureAudio();
      if (this.disposed || active.released) return;
      const now = this.runtime.contextTime();
      if (now === null) return;
      const when = Math.max(now, active.requestedContextTime ?? now);
      active.sounding = this.runtime.noteOn(active.trackId, active.pitch, velocity, when);
    } catch {
      // The next user gesture can retry AudioContext startup.
    }
  }

  private noteKey(note: Pick<ActiveMidiNote, "inputId" | "channel" | "pitch" | "trackId">): string {
    return JSON.stringify([note.inputId, note.channel, note.pitch, note.trackId]);
  }

  private releaseNotes(inputId: string, channel: number, pitch: number, timestamp: number): void {
    const releaseTiming = this.timing(timestamp);
    for (const [key, queue] of this.activeNotes) {
      const active = queue[0];
      if (
        !active ||
        active.inputId !== inputId ||
        active.channel !== channel ||
        active.pitch !== pitch
      ) {
        continue;
      }
      queue.shift();
      if (queue.length === 0) this.activeNotes.delete(key);
      this.releaseActiveNote(active, releaseTiming.contextTime, releaseTiming.recordingBeat);
    }
  }

  private releaseActiveNote(
    active: ActiveMidiNote,
    requestedContextTime: number | null,
    beat: number,
  ): void {
    if (active.released) return;
    active.released = true;
    active.recordingSession?.noteOff(active.id, beat);
    active.recordingSession = null;
    if (!active.sounding) return;
    const now = this.runtime.contextTime();
    if (now === null) return;
    this.runtime.noteOff(active.trackId, active.pitch, Math.max(now, requestedContextTime ?? now));
    active.sounding = false;
  }

  allNotesOff(inputId?: string, channel?: number): void {
    const contextTime = this.runtime.contextTime();
    const beat =
      this.runtime.recordingBeat?.(contextTime ?? undefined) ??
      Math.max(0, this.runtime.positionBeat());
    for (const [key, queue] of [...this.activeNotes]) {
      const keep: ActiveMidiNote[] = [];
      for (const active of queue) {
        if (
          (inputId !== undefined && active.inputId !== inputId) ||
          (channel !== undefined && active.channel !== channel)
        ) {
          keep.push(active);
          continue;
        }
        this.releaseActiveNote(active, contextTime, beat);
      }
      if (keep.length > 0) this.activeNotes.set(key, keep);
      else this.activeNotes.delete(key);
    }
    if (inputId === undefined || inputId === COMPUTER_KEYBOARD_INPUT_ID) {
      this.heldComputerCodes.clear();
    }
  }

  beginRecording(
    startBeat = this.runtime.positionBeat(),
    captureStartBeat?: number,
    captureStartContextTime: number | null = null,
  ): boolean {
    if (this.recording || this.runtime.armedInstrumentTrackIds().length === 0) return false;
    const contextTime = this.runtime.contextTime();
    const resolvedCaptureStartBeat =
      captureStartBeat ?? this.runtime.recordingBeat?.(contextTime ?? undefined) ?? startBeat;
    this.recording = new MidiRecordingSession(
      startBeat,
      resolvedCaptureStartBeat,
      captureStartContextTime,
    );
    return true;
  }

  stopRecording(stopBeat?: number): string[] {
    const recording = this.recording;
    if (!recording) return [];
    this.recording = null;
    const contextTime = this.runtime.contextTime();
    const captureStopBeat =
      stopBeat ??
      this.runtime.recordingBeat?.(contextTime ?? undefined) ??
      this.runtime.positionBeat();
    for (const queue of this.activeNotes.values()) {
      for (const active of queue) {
        if (active.recordingSession === recording) {
          recording.noteOff(active.id, captureStopBeat);
          active.recordingSession = null;
        }
      }
    }
    const clipIds: string[] = [];
    this.runtime.beginCaptureCommit?.();
    try {
      for (const capture of recording.finish(captureStopBeat)) {
        const clipId = this.runtime.createMidiClip(capture);
        if (clipId) clipIds.push(clipId);
      }
    } finally {
      this.runtime.endCaptureCommit?.();
    }
    return clipIds;
  }

  private cancelRecordingCapture(): boolean {
    const recording = this.recording;
    if (!recording) return false;
    this.recording = null;
    for (const queue of this.activeNotes.values()) {
      for (const active of queue) {
        if (active.recordingSession === recording) active.recordingSession = null;
      }
    }
    return true;
  }

  cancelRecording(): boolean {
    return this.cancelRecordingCapture();
  }

  dispose(): void {
    if (this.disposed) return;
    this.stopRecording();
    this.allNotesOff();
    this.disposed = true;
    this.detachLifecycleListeners();
    this.removeStoreSubscription?.();
    this.removeStoreSubscription = null;
    this.removeRecordingSubscription?.();
    this.removeRecordingSubscription = null;
    this.removeCaptureDiscontinuitySubscription?.();
    this.removeCaptureDiscontinuitySubscription = null;
    this.access?.removeEventListener("statechange", this.onAccessStateChange);
    this.access = null;
    for (const { input, listener } of this.boundInputs.values()) {
      input.removeEventListener("midimessage", listener);
    }
    this.boundInputs.clear();
  }
}

let singleton: MidiInputController | null = null;
let installReferences = 0;

export function getMidiCapability(runtime?: Pick<MidiInputRuntime, "isSupported">): MidiCapability {
  if (runtime) return runtime.isSupported() ? "supported" : "unsupported";
  return typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function"
    ? "supported"
    : "unsupported";
}

export function installMidiInput(): Cleanup {
  if (!singleton) {
    singleton = new MidiInputController();
    singleton.start();
  }
  installReferences += 1;
  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    installReferences = Math.max(0, installReferences - 1);
    if (installReferences > 0) return;
    singleton?.dispose();
    singleton = null;
  };
}

export function setMidiInputDevice(inputId: string | null): void {
  useMidiStore.getState().setSelectedInputId(inputId);
}

export function setMidiChannelFilter(filter: MidiChannelFilter): void {
  useMidiStore.getState().setChannelFilter(filter);
}

export function setMidiVelocityCurve(curve: MidiVelocityCurve): void {
  useMidiStore.getState().setVelocityCurve(curve);
}

export function enableComputerKeyboard(enabled = true): void {
  useMidiStore.getState().setComputerKeyboardEnabled(enabled);
}

export function allNotesOff(): void {
  singleton?.allNotesOff();
}

export function beginMidiRecording(
  startBeat?: number,
  captureStartBeat?: number,
  captureStartContextTime: number | null = null,
): boolean {
  return singleton?.beginRecording(startBeat, captureStartBeat, captureStartContextTime) ?? false;
}

export function stopMidiRecording(captureStopBeat?: number): string[] {
  return singleton?.stopRecording(captureStopBeat) ?? [];
}

export function cancelMidiRecording(): boolean {
  return singleton?.cancelRecording() ?? false;
}
