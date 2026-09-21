import { create } from "zustand";
import { produce } from "immer";
import type { Project, ProjectMeta } from "@/model/project";
import type { Send, Track, TrackType, TrackMixer } from "@/model/track";
import type { Clip, MidiClip, PatternClip, AudioClip } from "@/model/clip";
import type { Note, Step } from "@/model/note";
import {
  automationTargetKey,
  normalizeAutomationPoints,
  type AutomationLane,
  type AutomationPoint,
  type AutomationTarget,
} from "@/model/automation";
import { newId } from "@/lib/id";
import { wouldCreateCycle } from "@/audio/tracks/routingRules";
import { getSchedulableDeviceParams } from "@/audio/devices/registry";
import { useUiStore } from "@/state/uiStore";
import { useHistoryStore } from "@/state/historyStore";
import { t } from "@/i18n";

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

  if (!source || !target) return t("routing.trackNotFound");
  if (source.type === "master") return t("routing.masterSource");
  if (sourceTrackId === targetTrackId) return t("routing.self");
  if (target.type !== "bus" && target.type !== "master") {
    return t("routing.invalidTarget");
  }
  if (
    source.mixer.sends.some(
      (send, index) => index !== ignoredSendIndex && send.targetTrackId === targetTrackId,
    )
  ) {
    return t("routing.duplicate");
  }

  const cycleTracks =
    ignoredSendIndex >= 0 ? withoutSendAt(tracks, sourceTrackId, ignoredSendIndex) : tracks;
  if (wouldCreateCycle(cycleTracks, sourceTrackId, targetTrackId)) {
    return t("routing.cycle");
  }
  return null;
}

function showRoutingError(message: string): void {
  useUiStore.getState().showToast(message, "error");
}

function isAutomationTargetAvailable(
  tracks: readonly Track[],
  target: Readonly<AutomationTarget>,
): boolean {
  const track = tracks.find((candidate) => candidate.id === target.trackId);
  if (!track) return false;
  if (target.kind === "trackVolume" || target.kind === "trackPan") return true;
  if (target.kind === "trackSend") {
    return (
      Number.isInteger(target.sendIndex) &&
      (target.sendIndex ?? -1) >= 0 &&
      (target.sendIndex ?? -1) < track.mixer.sends.length
    );
  }
  if (!("deviceId" in target)) return false;
  const device = track.devices.find((candidate) => candidate.id === target.deviceId);
  return Boolean(
    device && getSchedulableDeviceParams(device.kind).some((param) => param.id === target.paramId),
  );
}

function removesTarget(
  lane: Readonly<AutomationLane>,
  target: Readonly<AutomationTarget>,
): boolean {
  return lane.points.length > 0 && automationTargetKey(lane.target) === automationTargetKey(target);
}

function confirmAutomationRemoval(target: Readonly<AutomationTarget>): boolean {
  const confirmer =
    typeof window !== "undefined" && typeof window.confirm === "function"
      ? window.confirm.bind(window)
      : (globalThis as { confirm?: (message: string) => boolean }).confirm;
  if (!confirmer) return true;
  const label =
    target.kind === "trackVolume"
      ? t("automation.removal.trackVolume")
      : target.kind === "trackPan"
        ? t("automation.removal.trackPan")
        : target.kind === "trackSend"
          ? t("automation.removal.sendLevel")
          : t("automation.removal.deviceParameter");
  return confirmer(t("automation.removalConfirm", { target: label }));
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
    version: 3,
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
    automation: [],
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
  updateSend: (sourceTrackId: string, targetTrackId: string, patch: Partial<Send>) => boolean;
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
  moveClipsToTrack: (ids: readonly string[], targetTrackId: string, beatDelta?: number) => boolean;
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
  removeAutomationForManualControl: (target: AutomationTarget) => boolean;
  addAutomationLane: (
    target: AutomationTarget,
    points?: readonly AutomationPoint[],
  ) => string | null;
  removeAutomationLane: (laneId: string) => void;
  setAutomationLanePoints: (laneId: string, points: readonly AutomationPoint[]) => void;
  upsertAutomationPoint: (laneId: string, point: AutomationPoint, previousBeat?: number) => void;
  removeAutomationPoint: (laneId: string, beat: number) => void;
  setAutomationPointCurve: (laneId: string, beat: number, curve: AutomationPoint["curve"]) => void;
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
          const removedSendIndexes = new Set(
            track.mixer.sends.flatMap((send, index) => (send.targetTrackId === id ? [index] : [])),
          );
          track.mixer.sends = track.mixer.sends.filter((send) => send.targetTrackId !== id);
          if (removedSendIndexes.size > 0) {
            s.project.automation = s.project.automation.flatMap((lane) => {
              if (lane.target.kind !== "trackSend" || lane.target.trackId !== track.id) {
                return [lane];
              }
              const sendIndex = lane.target.sendIndex ?? -1;
              if (removedSendIndexes.has(sendIndex)) return [];
              lane.target.sendIndex =
                sendIndex - [...removedSendIndexes].filter((v) => v < sendIndex).length;
              return [lane];
            });
          }
        }
        s.project.automation = s.project.automation.filter((lane) => lane.target.trackId !== id);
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

  updateTrackMixer: (id, patch) => {
    const automatedTargets: AutomationTarget[] = [];
    if (patch.volumeDb !== undefined) automatedTargets.push({ kind: "trackVolume", trackId: id });
    if (patch.pan !== undefined) automatedTargets.push({ kind: "trackPan", trackId: id });
    const lanes = get().project.automation.filter((lane) =>
      automatedTargets.some((target) => removesTarget(lane, target)),
    );
    if (lanes.length > 0 && !confirmAutomationRemoval(lanes[0]!.target)) return;
    if (lanes.length > 0)
      useHistoryStore.getState().pushBefore(t("history.automationRemoveForManualEdit"));
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === id);
        if (!t) return;
        // Send routes have graph-wide invariants and must go through the
        // dedicated actions below. Other mixer values remain cheap patches.
        const safePatch = { ...patch };
        delete safePatch.sends;
        Object.assign(t.mixer, safePatch);
        if (lanes.length > 0) {
          const ids = new Set(lanes.map((lane) => lane.id));
          s.project.automation = s.project.automation.filter((lane) => !ids.has(lane.id));
        }
        s.project.meta.updatedAt = Date.now();
      }),
    );
  },

  addSend: (sourceTrackId, targetTrackId, options = {}) => {
    const tracks = get().project.tracks;
    const routeError = validateSendRoute(tracks, sourceTrackId, targetTrackId);
    if (routeError) {
      showRoutingError(routeError);
      return false;
    }

    const amountDb = normalizeSendAmount(options.amountDb ?? -12);
    if (amountDb === null) {
      showRoutingError(t("routing.invalidLevel"));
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
    const sendIndex = source?.mixer.sends.findIndex((send) => send.targetTrackId === targetTrackId);
    if (!source || sendIndex === undefined || sendIndex < 0) return false;
    const currentSend = source.mixer.sends[sendIndex];
    if (!currentSend) return false;
    const automationTarget: AutomationTarget = {
      kind: "trackSend",
      trackId: sourceTrackId,
      sendIndex,
    };
    const automatedLane =
      patch.amountDb === undefined
        ? undefined
        : get().project.automation.find((lane) => removesTarget(lane, automationTarget));
    if (automatedLane && !confirmAutomationRemoval(automationTarget)) return false;

    const nextTargetTrackId = patch.targetTrackId ?? targetTrackId;
    const routeError = validateSendRoute(tracks, sourceTrackId, nextTargetTrackId, sendIndex);
    if (routeError) {
      showRoutingError(routeError);
      return false;
    }

    const amountDb = normalizeSendAmount(patch.amountDb ?? currentSend.amountDb);
    if (amountDb === null) {
      showRoutingError(t("routing.invalidLevel"));
      return false;
    }

    if (automatedLane)
      useHistoryStore.getState().pushBefore(t("history.automationRemoveForManualEdit"));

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
        if (automatedLane) {
          s.project.automation = s.project.automation.filter(
            (lane) => lane.id !== automatedLane.id,
          );
        }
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
        const removedIndex = source.mixer.sends.findIndex(
          (send) => send.targetTrackId === targetTrackId,
        );
        if (removedIndex < 0) return;
        const nextSends = source.mixer.sends.filter((send) => send.targetTrackId !== targetTrackId);
        source.mixer.sends = nextSends;
        s.project.automation = s.project.automation.flatMap((lane) => {
          if (lane.target.kind !== "trackSend" || lane.target.trackId !== sourceTrackId) {
            return [lane];
          }
          const laneIndex = lane.target.sendIndex ?? -1;
          if (laneIndex === removedIndex) return [];
          if (laneIndex > removedIndex) {
            lane.target.sendIndex = laneIndex - 1;
          }
          return [lane];
        });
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
          if (clip.type === "audio" && typeof safePatch.offsetBeats === "number") {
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
    const requestedOffset =
      options.targetBeat === undefined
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
        s.project.automation = s.project.automation.filter(
          (lane) =>
            lane.target.kind !== "deviceParam" ||
            lane.target.trackId !== trackId ||
            lane.target.deviceId !== deviceId,
        );
      }),
    ),

  setDeviceParam: (trackId, deviceId, param, value) => {
    const target: AutomationTarget = {
      kind: "deviceParam",
      trackId,
      deviceId,
      paramId: param,
    };
    const automatedLane = get().project.automation.find((lane) => removesTarget(lane, target));
    if (automatedLane && !confirmAutomationRemoval(target)) return;
    if (automatedLane)
      useHistoryStore.getState().pushBefore(t("history.automationRemoveForManualEdit"));
    set(
      produce((s: ProjectState) => {
        const t = s.project.tracks.find((x) => x.id === trackId);
        const d = t?.devices.find((x) => x.id === deviceId);
        if (!d) return;
        d.params[param] = value;
        if (automatedLane) {
          s.project.automation = s.project.automation.filter(
            (lane) => lane.id !== automatedLane.id,
          );
        }
        s.project.meta.updatedAt = Date.now();
      }),
    );
  },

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

  removeAutomationForManualControl: (target) => {
    const lanes = get().project.automation.filter((lane) => removesTarget(lane, target));
    if (lanes.length === 0) return true;
    if (!confirmAutomationRemoval(target)) return false;
    useHistoryStore.getState().pushBefore(t("history.automationRemoveForManualEdit"));
    const ids = new Set(lanes.map((lane) => lane.id));
    set(
      produce((s: ProjectState) => {
        s.project.automation = s.project.automation.filter((lane) => !ids.has(lane.id));
        s.project.meta.updatedAt = Date.now();
      }),
    );
    return true;
  },

  addAutomationLane: (target, points = []) => {
    const project = get().project;
    if (!isAutomationTargetAvailable(project.tracks, target)) return null;
    const key = automationTargetKey(target);
    const existing = project.automation.find((lane) => automationTargetKey(lane.target) === key);
    if (existing) return existing.id;
    const id = newId();
    useHistoryStore.getState().pushBefore(t("history.automationLaneAdd"));
    set(
      produce((s: ProjectState) => {
        s.project.automation.push({
          id,
          target: { ...target },
          points: normalizeAutomationPoints(points),
        });
        s.project.meta.updatedAt = Date.now();
      }),
    );
    return id;
  },

  removeAutomationLane: (laneId) => {
    if (!get().project.automation.some((lane) => lane.id === laneId)) return;
    useHistoryStore.getState().pushBefore(t("history.automationLaneDelete"));
    set(
      produce((s: ProjectState) => {
        s.project.automation = s.project.automation.filter((lane) => lane.id !== laneId);
        s.project.meta.updatedAt = Date.now();
      }),
    );
  },

  setAutomationLanePoints: (laneId, points) =>
    set(
      produce((s: ProjectState) => {
        const lane = s.project.automation.find((candidate) => candidate.id === laneId);
        if (!lane) return;
        lane.points = normalizeAutomationPoints(points);
        s.project.meta.updatedAt = Date.now();
      }),
    ),

  upsertAutomationPoint: (laneId, point, previousBeat) =>
    set(
      produce((s: ProjectState) => {
        const lane = s.project.automation.find((candidate) => candidate.id === laneId);
        if (!lane) return;
        const base =
          previousBeat === undefined
            ? lane.points
            : lane.points.filter((candidate) => candidate.beat !== previousBeat);
        lane.points = normalizeAutomationPoints([...base, point]);
        s.project.meta.updatedAt = Date.now();
      }),
    ),

  removeAutomationPoint: (laneId, beat) =>
    set(
      produce((s: ProjectState) => {
        const lane = s.project.automation.find((candidate) => candidate.id === laneId);
        if (!lane) return;
        lane.points = lane.points.filter((point) => point.beat !== beat);
        s.project.meta.updatedAt = Date.now();
      }),
    ),

  setAutomationPointCurve: (laneId, beat, curve) =>
    set(
      produce((s: ProjectState) => {
        const lane = s.project.automation.find((candidate) => candidate.id === laneId);
        const point = lane?.points.find((candidate) => candidate.beat === beat);
        if (!point) return;
        point.curve = curve;
        s.project.meta.updatedAt = Date.now();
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
