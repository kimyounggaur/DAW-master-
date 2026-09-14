import { create } from "zustand";
import { produce } from "immer";
import type { Project, ProjectMeta } from "@/model/project";
import type { Send, Track, TrackType, TrackMixer } from "@/model/track";
import type { Clip, MidiClip, PatternClip, AudioClip } from "@/model/clip";
import type { Note, Step } from "@/model/note";
import { newId } from "@/lib/id";
import { wouldCreateCycle } from "@/audio/tracks/routingRules";
import { useUiStore } from "@/state/uiStore";

const TRACK_COLORS: Record<TrackType, string> = {
  audio: "#3b82f6",
  instrument: "#a855f7",
  drum: "#f59e0b",
  bus: "#10b981",
  master: "#ef4444",
};

function defaultMixer(): TrackMixer {
  return {
    volumeDb: 0,
    pan: 0,
    muted: false,
    soloed: false,
    armed: false,
    sends: [],
    softClipperBypass: false,
  };
}

const SEND_MIN_DB = -60;
const SEND_MAX_DB = 6;

export interface AddSendOptions {
  amountDb?: number;
  preFader?: boolean;
}

export interface ClipUpdate {
  clipId: string;
  patch: Partial<Clip>;
}

export interface DuplicateClipsOptions {
  /** Relative offset applied to every copied clip. */
  beatOffset?: number;
  /** Align the earliest copied clip to this absolute beat. */
  targetBeat?: number;
}

function normalizeSendAmount(amountDb: number): number | null {
  if (!Number.isFinite(amountDb)) return null;
  return Math.max(SEND_MIN_DB, Math.min(SEND_MAX_DB, amountDb));
}

function withoutSendAt(
  tracks: readonly Track[],
  sourceTrackId: string,
  ignoredSendIndex: number,
): Track[] {
  return tracks.map((track) =>
    track.id === sourceTrackId
      ? {
          ...track,
          mixer: {
            ...track.mixer,
            sends: track.mixer.sends.filter((_, index) => index !== ignoredSendIndex),
          },
        }
      : track,
  );
}

function validateSendRoute(
  tracks: readonly Track[],
  sourceTrackId: string,
  targetTrackId: string,
  ignoredSendIndex = -1,
): string | null {
  const source = tracks.find((track) => track.id === sourceTrackId);
  const target = tracks.find((track) => track.id === targetTrackId);

  if (!source || !target) return "Send 라우팅을 만들 트랙을 찾지 못했습니다.";
  if (source.type === "master") return "Master 트랙에서는 send를 만들 수 없습니다.";
  if (sourceTrackId === targetTrackId) return "트랙을 자기 자신에게 send할 수 없습니다.";
  if (target.type !== "bus" && target.type !== "master") {
    return "Send 대상은 bus 또는 master 트랙이어야 합니다.";
  }
  if (
    source.mixer.sends.some(
      (send, index) => index !== ignoredSendIndex && send.targetTrackId === targetTrackId,
    )
  ) {
    return "같은 대상의 send가 이미 있습니다.";
  }

  const cycleTracks =
    ignoredSendIndex >= 0 ? withoutSendAt(tracks, sourceTrackId, ignoredSendIndex) : tracks;
  if (wouldCreateCycle(cycleTracks, sourceTrackId, targetTrackId)) {
    return "피드백 순환 라우팅은 만들 수 없습니다.";
  }
  return null;
}

function showRoutingError(message: string): void {
  useUiStore.getState().showToast(message, "error");
}

export function trackAcceptsClip(track: Readonly<Track>, clip: Readonly<Clip>): boolean {
  if (track.name === "Metronome") return false;
  if (clip.type === "audio") return track.type === "audio";
  if (clip.type === "midi") return track.type === "instrument";
  return track.type === "drum";
}

function removeClipReferences(track: Track, clipId: string): void {
  track.timelineClips = track.timelineClips.filter((id) => id !== clipId);
  track.launcherSlots = track.launcherSlots.map((id) => (id === clipId ? null : id));
}

function cloneClipWithNewIds(clip: Readonly<Clip>, id: string): Clip {
  if (clip.type === "audio") return { ...clip, id };
  if (clip.type === "midi") {
    return {
      ...clip,
      id,
      notes: clip.notes.map((note) => ({ ...note, id: newId() })),
    };
  }
  return {
    ...clip,
    id,
    steps: clip.steps.map((row) => row.map((step) => ({ ...step }))),
  };
}

function createTrack(type: TrackType, name: string): Track {
  return {
    id: newId(),
    type,
    name,
    color: TRACK_COLORS[type],
    height: 64,
    mixer: defaultMixer(),
    devices: [],
    launcherSlots: [null, null, null, null, null, null, null, null],
    timelineClips: [],
  };
}

function createMaster(): Track {
  return { ...createTrack("master", "Master"), height: 48 };
}

function createMetronomeTrack(): Track {
  const t = createTrack("instrument", "Metronome");
  t.color = "#6b7280";
  t.height = 28;
  return t;
}

function emptyProject(): Project {
  const now = Date.now();
  const meta: ProjectMeta = {
    title: "Untitled",
    bpm: 120,
    timeSig: [4, 4],
    key: { tonic: "C", scale: "minor" },
    createdAt: now,
    updatedAt: now,
  };
  return {
    id: newId(),
    version: 2,
    meta,
    tracks: [createMetronomeTrack(), createMaster()],
    clips: {},
    scenes: [
      { id: newId(), name: "Scene 1" },
      { id: newId(), name: "Scene 2" },
      { id: newId(), name: "Scene 3" },
      { id: newId(), name: "Scene 4" },
      { id: newId(), name: "Scene 5" },
      { id: newId(), name: "Scene 6" },
      { id: newId(), name: "Scene 7" },
      { id: newId(), name: "Scene 8" },
    ],
    arrangement: { lengthBars: 32 },
    markers: [],
  };
}

export interface ProjectState {
  project: Project;
  /**
   * Changes only when the complete project object is replaced. Audio services
   * use this boundary to invalidate scheduled work even when the loaded
   * project keeps the same persisted id (for example undo/redo).
   */
  projectLoadRevision: number;
  createEmptyProject: () => void;
  loadProject: (p: Project) => void;
  addTrack: (type: TrackType, name?: string) => string;
  removeTrack: (id: string) => void;
  renameTrack: (id: string, name: string) => void;
  updateTrackMixer: (id: string, patch: Partial<TrackMixer>) => void;
  addSend: (sourceTrackId: string, targetTrackId: string, options?: AddSendOptions) => boolean;
  updateSend: (
    sourceTrackId: string,
    targetTrackId: string,
    patch: Partial<Send>,
  ) => boolean;
  removeSend: (sourceTrackId: string, targetTrackId: string) => void;
  setBpm: (bpm: number) => void;
  setKey: (tonic: import("@/model/project").Pitch, scale: import("@/model/project").Scale) => void;
  setTitle: (title: string) => void;
  setLengthBars: (bars: number) => void;
  addClip: (
    trackId: string,
    type: Clip["type"],
    startBeat: number,
    lengthBeats: number,
    extra?: Partial<Clip>,
  ) => string;
  moveClip: (clipId: string, newStartBeat: number) => void;
  resizeClip: (clipId: string, newLengthBeats: number) => void;
  deleteClip: (clipId: string) => void;
  deleteClips: (ids: readonly string[]) => void;
  updateClips: (updates: ReadonlyArray<ClipUpdate>) => void;
  duplicateClips: (ids: readonly string[], options?: DuplicateClipsOptions) => string[];
  moveClipsToTrack: (
    ids: readonly string[],
    targetTrackId: string,
    beatDelta?: number,
  ) => boolean;
  splitClip: (clipId: string, atBeat: number) => void;
  updateClip: (clipId: string, patch: Partial<Clip>) => void;
  setClipNotes: (clipId: string, notes: Note[]) => void;
  setClipSteps: (clipId: string, steps: Step[][]) => void;
  setClipSwing: (clipId: string, swing: number) => void;
  setLauncherSlot: (trackId: string, sceneIndex: number, clipId: string | null) => void;
  upsertDevice: (trackId: string, deviceKind: string) => string;
  removeDevice: (trackId: string, deviceId: string) => void;
  setDeviceParam: (trackId: string, deviceId: string, param: string, value: number) => void;
  setDeviceBypass: (trackId: string, deviceId: string, bypass: boolean) => void;
  setInstrument: (trackId: string, deviceKind: string) => void;
  setInstrumentParam: (trackId: string, param: string, value: number) => void;
}

export const useProjectStore = create<ProjectState>()((set, get) => ({
  project: emptyProject(),
  projectLoadRevision: 0,

  createEmptyProject: () =>
    set((state) => ({
      project: emptyProject(),
      projectLoadRevision: state.projectLoadRevision + 1,
    })),

  loadProject: (p) =>
    set((state) => ({
      project: p,
      projectLoadRevision: state.projectLoadRevision + 1,
    })),

  addTrack: (type, name) => {
    if (type === "master") {
      const existingMaster = get().project.tracks.find((track) => track.type === "master");
      if (existingMaster) return existingMaster.id;
    }
    const id = newId();
    set(
      produce((s: ProjectState) => {
        const masterIdx = s.project.tracks.findIndex((t) => t.type === "master");
        const t = createTrack(type, name ?? defaultTrackName(type, s.project.tracks));
        t.id = id;
        if (masterIdx >= 0) s.project.tracks.splice(masterIdx, 0, t);
        else s.project.tracks.push(t);
        s.project.meta.updatedAt = Date.now();
      }),
    );
    return id;
  },

  removeTrack: (id) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === id);
        if (!t || t.type === "master" || t.name === "Metronome") return;
        const idx = s.project.tracks.findIndex((x) => x.id === id);
        if (idx >= 0) s.project.tracks.splice(idx, 1);
        for (const clipId of t.timelineClips) delete s.project.clips[clipId];
        for (const clipId of t.launcherSlots) if (clipId) delete s.project.clips[clipId];
        for (const track of s.project.tracks) {
          track.mixer.sends = track.mixer.sends.filter((send) => send.targetTrackId !== id);
        }
        s.project.meta.updatedAt = Date.now();
      }),
    ),

  renameTrack: (id, name) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === id);
        if (t) t.name = name;
      }),
    ),

  updateTrackMixer: (id, patch) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === id);
        if (!t) return;
        // Send routes have graph-wide invariants and must go through the
        // dedicated actions below. Other mixer values remain cheap patches.
        const safePatch = { ...patch };
        delete safePatch.sends;
        Object.assign(t.mixer, safePatch);
      }),
    ),

  addSend: (sourceTrackId, targetTrackId, options = {}) => {
    const tracks = get().project.tracks;
    const routeError = validateSendRoute(tracks, sourceTrackId, targetTrackId);
    if (routeError) {
      showRoutingError(routeError);
      return false;
    }

    const amountDb = normalizeSendAmount(options.amountDb ?? -12);
    if (amountDb === null) {
      showRoutingError("Send 레벨은 유효한 숫자여야 합니다.");
      return false;
    }

    set(
      produce((s: ProjectState) => {
        const source = s.project.tracks.find((track) => track.id === sourceTrackId);
        if (!source) return;
        source.mixer.sends.push({
          targetTrackId,
          amountDb,
          preFader: options.preFader ?? false,
        });
        s.project.meta.updatedAt = Date.now();
      }),
    );
    return true;
  },

  updateSend: (sourceTrackId, targetTrackId, patch) => {
    const tracks = get().project.tracks;
    const source = tracks.find((track) => track.id === sourceTrackId);
    const sendIndex = source?.mixer.sends.findIndex(
      (send) => send.targetTrackId === targetTrackId,
    );
    if (!source || sendIndex === undefined || sendIndex < 0) return false;
    const currentSend = source.mixer.sends[sendIndex];
    if (!currentSend) return false;

    const nextTargetTrackId = patch.targetTrackId ?? targetTrackId;
    const routeError = validateSendRoute(
      tracks,
      sourceTrackId,
      nextTargetTrackId,
      sendIndex,
    );
    if (routeError) {
      showRoutingError(routeError);
      return false;
    }

    const amountDb = normalizeSendAmount(patch.amountDb ?? currentSend.amountDb);
    if (amountDb === null) {
      showRoutingError("Send 레벨은 유효한 숫자여야 합니다.");
      return false;
    }

    set(
      produce((s: ProjectState) => {
        const mutableSource = s.project.tracks.find((track) => track.id === sourceTrackId);
        const send = mutableSource?.mixer.sends.find(
          (candidate) => candidate.targetTrackId === targetTrackId,
        );
        if (!send) return;
        send.targetTrackId = nextTargetTrackId;
        send.amountDb = amountDb;
        if (patch.preFader !== undefined) send.preFader = patch.preFader;
        s.project.meta.updatedAt = Date.now();
      }),
    );
    return true;
  },

  removeSend: (sourceTrackId, targetTrackId) =>
    set(
      produce((s: ProjectState) => {
        const source = s.project.tracks.find((track) => track.id === sourceTrackId);
        if (!source) return;
        const nextSends = source.mixer.sends.filter(
          (send) => send.targetTrackId !== targetTrackId,
        );
        if (nextSends.length === source.mixer.sends.length) return;
        source.mixer.sends = nextSends;
        s.project.meta.updatedAt = Date.now();
      }),
    ),

  setBpm: (bpm) =>
    set(
      produce((s: ProjectState) => {
        s.project.meta.bpm = Math.max(20, Math.min(300, bpm));
      }),
    ),

  setKey: (tonic, scale) =>
    set(
      produce((s: ProjectState) => {
        s.project.meta.key = { tonic, scale };
      }),
    ),

  setTitle: (title) =>
    set(
      produce((s: ProjectState) => {
        s.project.meta.title = title;
      }),
    ),

  setLengthBars: (bars) =>
    set(
      produce((s: ProjectState) => {
        s.project.arrangement.lengthBars = Math.max(4, bars);
      }),
    ),

  addClip: (trackId, type, startBeat, lengthBeats, extra) => {
    const id = newId();
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        if (!t) return;
        const base = {
          id,
          trackId,
          name: t.name,
          startBeat,
          lengthBeats,
          loop: false,
        };
        let clip: Clip;
        if (type === "midi") {
          clip = { ...base, type: "midi", notes: [], ...(extra ?? {}) } as MidiClip;
        } else if (type === "pattern") {
          const stepCount = (extra as Partial<PatternClip>)?.stepCount ?? 16;
          const rows = 8;
          const steps: Step[][] = Array.from({ length: rows }, () =>
            Array.from({ length: stepCount }, () => ({ on: false, velocity: 0.8, micro: 0 })),
          );
          clip = {
            ...base,
            type: "pattern",
            steps,
            stepCount,
            swing: 0,
            ...(extra ?? {}),
          } as PatternClip;
        } else {
          clip = {
            ...base,
            type: "audio",
            sampleId: "",
            offsetBeats: 0,
            gainDb: 0,
            fadeInBeats: 0,
            fadeOutBeats: 0,
            pitchSemitones: 0,
            ...(extra ?? {}),
          } as AudioClip;
        }
        s.project.clips[id] = clip;
        t.timelineClips.push(id);
      }),
    );
    return id;
  },

  moveClip: (clipId, newStartBeat) =>
    set(
      produce((s: ProjectState) => {
        const c = s.project.clips[clipId];
        if (c) c.startBeat = Math.max(0, newStartBeat);
      }),
    ),

  resizeClip: (clipId, newLengthBeats) =>
    set(
      produce((s: ProjectState) => {
        const c = s.project.clips[clipId];
        if (c) c.lengthBeats = Math.max(0.25, newLengthBeats);
      }),
    ),

  deleteClip: (clipId) =>
    set(
      produce((s: ProjectState) => {
        const c = s.project.clips[clipId];
        if (!c) return;
        const t = s.project.tracks.find((x) => x.id === c.trackId);
        if (t) removeClipReferences(t, clipId);
        delete s.project.clips[clipId];
      }),
    ),

  deleteClips: (ids) => {
    const uniqueIds = new Set(ids);
    if (uniqueIds.size === 0) return;
    set(
      produce((s: ProjectState) => {
        let changed = false;
        for (const clipId of uniqueIds) {
          const clip = s.project.clips[clipId];
          if (!clip) continue;
          const track = s.project.tracks.find((candidate) => candidate.id === clip.trackId);
          if (track) removeClipReferences(track, clipId);
          delete s.project.clips[clipId];
          changed = true;
        }
        if (changed) s.project.meta.updatedAt = Date.now();
      }),
    );
  },

  updateClips: (updates) => {
    if (updates.length === 0) return;
    set(
      produce((s: ProjectState) => {
        let changed = false;
        for (const { clipId, patch } of updates) {
          const clip = s.project.clips[clipId];
          if (!clip) continue;

          const requestedTrackId = patch.trackId;
          if (requestedTrackId && requestedTrackId !== clip.trackId) {
            const target = s.project.tracks.find((track) => track.id === requestedTrackId);
            if (!target || !trackAcceptsClip(target, clip)) continue;
            const source = s.project.tracks.find((track) => track.id === clip.trackId);
            if (source) removeClipReferences(source, clipId);
            if (!target.timelineClips.includes(clipId)) target.timelineClips.push(clipId);
            clip.trackId = requestedTrackId;
            changed = true;
          }

          const safePatch = { ...patch } as Partial<Clip> & Record<string, unknown>;
          delete safePatch.id;
          delete safePatch.type;
          delete safePatch.trackId;
          if (typeof safePatch.startBeat === "number") {
            safePatch.startBeat = Number.isFinite(safePatch.startBeat)
              ? Math.max(0, safePatch.startBeat)
              : clip.startBeat;
          } else if ("startBeat" in safePatch) {
            delete safePatch.startBeat;
          }
          if (typeof safePatch.lengthBeats === "number") {
            safePatch.lengthBeats = Number.isFinite(safePatch.lengthBeats)
              ? Math.max(0.25, safePatch.lengthBeats)
              : clip.lengthBeats;
          } else if ("lengthBeats" in safePatch) {
            delete safePatch.lengthBeats;
          }
          if (
            clip.type === "audio" &&
            typeof safePatch.offsetBeats === "number"
          ) {
            safePatch.offsetBeats = Number.isFinite(safePatch.offsetBeats)
              ? Math.max(0, safePatch.offsetBeats)
              : clip.offsetBeats;
          } else if ("offsetBeats" in safePatch) {
            delete safePatch.offsetBeats;
          }
          Object.assign(clip, safePatch);
          changed = true;
        }
        if (changed) s.project.meta.updatedAt = Date.now();
      }),
    );
  },

  duplicateClips: (ids, options = {}) => {
    const project = get().project;
    const sourceClips = [...new Set(ids)]
      .map((id) => project.clips[id])
      .filter((clip): clip is Clip => clip !== undefined);
    if (sourceClips.length === 0) return [];

    const earliestBeat = Math.min(...sourceClips.map((clip) => clip.startBeat));
    const requestedOffset = options.targetBeat === undefined
      ? (options.beatOffset ?? 0)
      : options.targetBeat - earliestBeat;
    const finiteOffset = Number.isFinite(requestedOffset) ? requestedOffset : 0;
    const beatOffset = Math.max(finiteOffset, -earliestBeat);
    const duplicates = sourceClips.map((clip) => {
      const id = newId();
      const duplicate = cloneClipWithNewIds(clip, id);
      duplicate.startBeat = Math.max(0, clip.startBeat + beatOffset);
      return duplicate;
    });

    set(
      produce((s: ProjectState) => {
        for (const duplicate of duplicates) {
          const track = s.project.tracks.find((candidate) => candidate.id === duplicate.trackId);
          if (!track || !trackAcceptsClip(track, duplicate)) continue;
          s.project.clips[duplicate.id] = duplicate;
          track.timelineClips.push(duplicate.id);
        }
        s.project.meta.updatedAt = Date.now();
      }),
    );
    return duplicates.map((clip) => clip.id);
  },

  moveClipsToTrack: (ids, targetTrackId, beatDelta = 0) => {
    const state = get();
    const target = state.project.tracks.find((track) => track.id === targetTrackId);
    const clips = [...new Set(ids)]
      .map((id) => state.project.clips[id])
      .filter((clip): clip is Clip => clip !== undefined);
    if (!target || clips.length === 0 || clips.some((clip) => !trackAcceptsClip(target, clip))) {
      return false;
    }

    const minimumStart = Math.min(...clips.map((clip) => clip.startBeat));
    const safeDelta = Math.max(Number.isFinite(beatDelta) ? beatDelta : 0, -minimumStart);
    get().updateClips(
      clips.map((clip) => ({
        clipId: clip.id,
        patch: {
          trackId: targetTrackId,
          startBeat: clip.startBeat + safeDelta,
        },
      })),
    );
    return true;
  },

  splitClip: (clipId, atBeat) =>
    set(
      produce((s: ProjectState) => {
        const c = s.project.clips[clipId];
        if (!c) return;
        if (atBeat <= c.startBeat || atBeat >= c.startBeat + c.lengthBeats) return;
        const leftLength = atBeat - c.startBeat;
        const newLen = c.startBeat + c.lengthBeats - atBeat;
        const newId2 = newId();
        const cloned = cloneClipWithNewIds(c, newId2);
        cloned.startBeat = atBeat;
        cloned.lengthBeats = newLen;
        if (cloned.type === "audio") {
          cloned.offsetBeats += leftLength * 2 ** (cloned.pitchSemitones / 12);
        }
        c.lengthBeats = leftLength;
        s.project.clips[newId2] = cloned;
        const t = s.project.tracks.find((x) => x.id === c.trackId);
        if (t) t.timelineClips.push(newId2);
      }),
    ),

  updateClip: (clipId, patch) =>
    set(
      produce((s: ProjectState) => {
        const c = s.project.clips[clipId];
        if (c) Object.assign(c, patch);
      }),
    ),

  setClipNotes: (clipId, notes) =>
    set(
      produce((s: ProjectState) => {
        const c = s.project.clips[clipId];
        if (c && c.type === "midi") c.notes = notes;
      }),
    ),

  setClipSteps: (clipId, steps) =>
    set(
      produce((s: ProjectState) => {
        const c = s.project.clips[clipId];
        if (c && c.type === "pattern") c.steps = steps;
      }),
    ),

  setClipSwing: (clipId, swing) =>
    set(
      produce((s: ProjectState) => {
        const c = s.project.clips[clipId];
        if (c && c.type === "pattern") c.swing = Math.max(0, Math.min(0.5, swing));
      }),
    ),

  setLauncherSlot: (trackId, sceneIndex, clipId) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        if (t && sceneIndex >= 0 && sceneIndex < t.launcherSlots.length) {
          t.launcherSlots[sceneIndex] = clipId;
        }
      }),
    ),

  upsertDevice: (trackId, deviceKind) => {
    const id = newId();
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        if (!t) return;
        t.devices.push({ id, kind: deviceKind, bypass: false, params: {} });
      }),
    );
    return id;
  },

  removeDevice: (trackId, deviceId) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        if (!t) return;
        t.devices = t.devices.filter((d) => d.id !== deviceId);
      }),
    ),

  setDeviceParam: (trackId, deviceId, param, value) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        const d = t?.devices.find((x) => x.id === deviceId);
        if (d) d.params[param] = value;
      }),
    ),

  setDeviceBypass: (trackId, deviceId, bypass) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        const d = t?.devices.find((x) => x.id === deviceId);
        if (d) d.bypass = bypass;
      }),
    ),

  setInstrument: (trackId, deviceKind) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        if (!t) return;
        t.instrument = { id: newId(), kind: deviceKind, bypass: false, params: {} };
      }),
    ),

  setInstrumentParam: (trackId, param, value) =>
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        if (t?.instrument) t.instrument.params[param] = value;
      }),
    ),
}));

function defaultTrackName(type: TrackType, existing: Track[]): string {
  const baseName: Record<TrackType, string> = {
    audio: "Audio",
    instrument: "Instrument",
    drum: "Drums",
    bus: "Bus",
    master: "Master",
  };
  const count = existing.filter((t) => t.type === type).length + 1;
  return `${baseName[type]} ${count}`;
}

export function getClipById(state: ProjectState, clipId: string): Clip | undefined {
  return state.project.clips[clipId];
}

export function getTrackById(state: ProjectState, trackId: string): Track | undefined {
  return state.project.tracks.find((t) => t.id === trackId);
}

export { emptyProject };
