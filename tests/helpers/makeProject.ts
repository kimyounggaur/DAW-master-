import type { AudioClip, Clip, ClipType, MidiClip, PatternClip } from "@/model/clip";
import type { Note, Step } from "@/model/note";
import type { Project } from "@/model/project";
import type { DeviceState, Track, TrackMixer, TrackType } from "@/model/track";

interface BaseClipSpec {
  id?: string;
  name?: string;
  startBeat?: number;
  lengthBeats?: number;
  loop?: boolean;
}

export interface AudioClipSpec extends BaseClipSpec {
  type: "audio";
  sampleId?: string;
  offsetBeats?: number;
  gainDb?: number;
  fadeInBeats?: number;
  fadeOutBeats?: number;
  pitchSemitones?: number;
}

export interface MidiClipSpec extends BaseClipSpec {
  type: "midi";
  notes?: Note[];
}

export interface PatternClipSpec extends BaseClipSpec {
  type: "pattern";
  steps?: Step[][];
  stepCount?: 16 | 32;
  swing?: number;
}

export type TestClipSpec = AudioClipSpec | MidiClipSpec | PatternClipSpec;

export interface TestTrackSpec {
  id?: string;
  type: TrackType;
  name?: string;
  color?: string;
  height?: number;
  mixer?: Partial<TrackMixer>;
  devices?: DeviceState[];
  instrument?: DeviceState;
  clips?: TestClipSpec[];
  launcherSlots?: (string | null)[];
}

export interface MakeProjectOptions {
  id?: string;
  title?: string;
  bpm?: number;
  timeSig?: [number, number];
  trackType?: TrackType;
  clipType?: ClipType;
  notes?: Note[];
  tracks?: TestTrackSpec[];
  lengthBars?: number;
  includeMaster?: boolean;
}

const TRACK_COLORS: Record<TrackType, string> = {
  audio: "#3b82f6",
  instrument: "#a855f7",
  drum: "#f59e0b",
  bus: "#10b981",
  master: "#ef4444",
};

function makeMixer(patch: Partial<TrackMixer> = {}): TrackMixer {
  return {
    volumeDb: 0,
    pan: 0,
    muted: false,
    soloed: false,
    armed: false,
    sends: [],
    ...patch,
  };
}

function makeDefaultSteps(stepCount: 16 | 32): Step[][] {
  return Array.from({ length: 8 }, () =>
    Array.from({ length: stepCount }, () => ({
      on: false,
      velocity: 0.8,
      micro: 0,
    })),
  );
}

function makeClip(spec: TestClipSpec, trackId: string, index: number): Clip {
  const base = {
    id: spec.id ?? `${trackId}-clip-${index + 1}`,
    trackId,
    name: spec.name ?? `Clip ${index + 1}`,
    startBeat: spec.startBeat ?? 0,
    lengthBeats: spec.lengthBeats ?? 4,
    loop: spec.loop ?? false,
  };

  if (spec.type === "audio") {
    const clip: AudioClip = {
      ...base,
      type: "audio",
      sampleId: spec.sampleId ?? "sample-1",
      offsetBeats: spec.offsetBeats ?? 0,
      gainDb: spec.gainDb ?? 0,
      fadeInBeats: spec.fadeInBeats ?? 0,
      fadeOutBeats: spec.fadeOutBeats ?? 0,
      pitchSemitones: spec.pitchSemitones ?? 0,
    };
    return clip;
  }

  if (spec.type === "midi") {
    const clip: MidiClip = {
      ...base,
      type: "midi",
      notes: spec.notes ?? [],
    };
    return clip;
  }

  const stepCount = spec.stepCount ?? 16;
  const clip: PatternClip = {
    ...base,
    type: "pattern",
    steps: spec.steps ?? makeDefaultSteps(stepCount),
    stepCount,
    swing: spec.swing ?? 0,
  };
  return clip;
}

function defaultInstrument(type: TrackType, index: number): DeviceState | undefined {
  if (type === "drum") {
    return {
      id: `instrument-${index + 1}`,
      kind: "drumSampler",
      bypass: false,
      params: {},
    };
  }
  if (type === "instrument") {
    return {
      id: `instrument-${index + 1}`,
      kind: "simpleSynth",
      bypass: false,
      params: {},
    };
  }
  return undefined;
}

function makeTrack(spec: TestTrackSpec, index: number, clips: Record<string, Clip>): Track {
  const id = spec.id ?? `track-${index + 1}`;
  const trackClips = (spec.clips ?? []).map((clipSpec, clipIndex) => {
    const clip = makeClip(clipSpec, id, clipIndex);
    clips[clip.id] = clip;
    return clip.id;
  });
  const instrument = spec.instrument ?? defaultInstrument(spec.type, index);
  const track: Track = {
    id,
    type: spec.type,
    name: spec.name ?? `${spec.type} ${index + 1}`,
    color: spec.color ?? TRACK_COLORS[spec.type],
    height: spec.height ?? (spec.type === "master" ? 48 : 64),
    mixer: makeMixer(spec.mixer),
    devices: spec.devices ?? [],
    launcherSlots: spec.launcherSlots ?? [null, null, null, null, null, null, null, null],
    timelineClips: trackClips,
  };
  if (instrument) track.instrument = instrument;
  return track;
}

function inferTrackType(clipType: ClipType): TrackType {
  if (clipType === "audio") return "audio";
  if (clipType === "pattern") return "drum";
  return "instrument";
}

export function makeProject(options: MakeProjectOptions = {}): Project {
  const now = 1_700_000_000_000;
  const clipType = options.clipType ?? "midi";
  const trackType = options.trackType ?? inferTrackType(clipType);
  const defaultClip: TestClipSpec =
    clipType === "audio"
      ? { type: "audio" }
      : clipType === "pattern"
        ? { type: "pattern" }
        : { type: "midi", notes: options.notes ?? [] };
  const trackSpecs = options.tracks ?? [
    {
      id: "track-1",
      type: trackType,
      clips: [defaultClip],
    },
  ];
  const clips: Record<string, Clip> = {};
  const tracks = trackSpecs.map((spec, index) => makeTrack(spec, index, clips));
  const hasMaster = tracks.some((track) => track.type === "master");
  if ((options.includeMaster ?? true) && !hasMaster) {
    tracks.push(makeTrack({ id: "master", type: "master", name: "Master" }, tracks.length, clips));
  }

  return {
    id: options.id ?? "project-1",
    version: 3,
    meta: {
      title: options.title ?? "Test Project",
      bpm: options.bpm ?? 120,
      timeSig: options.timeSig ?? [4, 4],
      key: { tonic: "C", scale: "minor" },
      createdAt: now,
      updatedAt: now,
    },
    tracks,
    clips,
    scenes: [{ id: "scene-1", name: "Scene 1" }],
    arrangement: { lengthBars: options.lengthBars ?? 32 },
    markers: [],
    automation: [],
  };
}
