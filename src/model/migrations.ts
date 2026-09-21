import type { Clip } from "./clip";
import {
  automationTargetKey,
  normalizeAutomationPoints,
  type AutomationLane,
  type AutomationPoint,
  type AutomationTarget,
} from "./automation";
import type { Pitch, Project, Scale } from "./project";
import type { DeviceState, Send, Track, TrackMixer, TrackType } from "./track";
import { getSchedulableDeviceParams } from "@/audio/devices/registry";
import { t } from "@/i18n";

export const CURRENT_VERSION = 3 as const;

export interface RecoveryIssue {
  path: string;
  message: string;
}

export interface MigrationResult {
  project: Project;
  recovered: boolean;
  issues: RecoveryIssue[];
}

export class ProjectMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectMigrationError";
  }
}

type UnknownRecord = Record<string, unknown>;
type ReportIssue = (path: string, message: string) => void;

interface VersionMigration {
  from: number;
  to: number;
  apply: (value: UnknownRecord) => UnknownRecord;
}

const TRACK_TYPES = new Set<TrackType>(["audio", "instrument", "drum", "bus", "master"]);
const PITCHES = new Set<Pitch>(["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]);
const SCALES = new Set<Scale>([
  "major",
  "minor",
  "dorian",
  "mixolydian",
  "phrygian",
  "lydian",
  "locrian",
]);

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
}

function parseDevice(
  value: unknown,
  fallbackId: string,
  path: string,
  report: ReportIssue,
): DeviceState | null {
  if (!isRecord(value) || typeof value.kind !== "string" || value.kind.length === 0) {
    report(path, t("migration.deviceSkipped"));
    return null;
  }
  const params: Record<string, number> = {};
  if (isRecord(value.params)) {
    for (const [key, candidate] of Object.entries(value.params)) {
      if (typeof candidate === "number" && Number.isFinite(candidate)) {
        params[key] = candidate;
      } else {
        report(`${path}.params.${key}`, t("migration.deviceParamRemoved"));
      }
    }
  } else if (value.params !== undefined) {
    report(`${path}.params`, t("migration.deviceParamsReset"));
  }
  if (typeof value.id !== "string" || value.id.length === 0) {
    report(`${path}.id`, t("migration.deviceIdRecovered", { id: fallbackId }));
  }
  return {
    id: text(value.id, fallbackId),
    kind: value.kind,
    bypass: bool(value.bypass),
    params,
  };
}

function parseMixer(value: unknown, path: string, report: ReportIssue): TrackMixer {
  const source = isRecord(value) ? value : {};
  if (value !== undefined && !isRecord(value)) {
    report(path, t("migration.mixerRecovered"));
  }
  const sends: Send[] = [];
  if (Array.isArray(source.sends)) {
    source.sends.forEach((entry, index) => {
      if (
        !isRecord(entry) ||
        typeof entry.targetTrackId !== "string" ||
        entry.targetTrackId.length === 0
      ) {
        report(`${path}.sends[${index}]`, t("migration.sendSkipped"));
        return;
      }
      sends.push({
        targetTrackId: entry.targetTrackId,
        amountDb: finite(entry.amountDb, -12),
        preFader: bool(entry.preFader),
      });
    });
  } else if (source.sends !== undefined) {
    report(`${path}.sends`, t("migration.sendsReset"));
  }
  return {
    volumeDb: finite(source.volumeDb, 0),
    pan: Math.max(-1, Math.min(1, finite(source.pan, 0))),
    muted: bool(source.muted),
    soloed: bool(source.soloed),
    armed: bool(source.armed),
    sends,
    softClipperBypass: bool(source.softClipperBypass),
  };
}

function parseTrack(value: unknown, index: number, report: ReportIssue): Track | null {
  const path = `tracks[${index}]`;
  if (!isRecord(value) || !TRACK_TYPES.has(value.type as TrackType)) {
    report(path, t("migration.trackSkipped"));
    return null;
  }
  const type = value.type as TrackType;
  const fallbackId = `recovered-track-${index + 1}`;
  const id = text(value.id, fallbackId);
  if (id === fallbackId && value.id !== fallbackId) {
    report(`${path}.id`, t("migration.trackIdRecovered", { id: fallbackId }));
  }
  const devices: DeviceState[] = [];
  if (Array.isArray(value.devices)) {
    value.devices.forEach((device, deviceIndex) => {
      const parsed = parseDevice(
        device,
        `${id}-device-${deviceIndex + 1}`,
        `${path}.devices[${deviceIndex}]`,
        report,
      );
      if (parsed) devices.push(parsed);
    });
  } else if (value.devices !== undefined) {
    report(`${path}.devices`, t("migration.deviceChainReset"));
  }
  const instrument =
    value.instrument === undefined
      ? null
      : parseDevice(value.instrument, `${id}-instrument`, `${path}.instrument`, report);
  const launcherSlots = Array.isArray(value.launcherSlots)
    ? value.launcherSlots.map((slot, slotIndex) => {
        if (slot === null || typeof slot === "string") return slot;
        report(`${path}.launcherSlots[${slotIndex}]`, t("migration.launcherSlotRemoved"));
        return null;
      })
    : Array.from({ length: 8 }, () => null);
  if (value.launcherSlots !== undefined && !Array.isArray(value.launcherSlots)) {
    report(`${path}.launcherSlots`, t("migration.launcherSlotsReset"));
  }
  const track: Track = {
    id,
    type,
    name: text(value.name, `${type} ${index + 1}`),
    color: text(value.color, "#6b7280"),
    height: Math.max(28, finite(value.height, type === "master" ? 48 : 64)),
    mixer: parseMixer(value.mixer, `${path}.mixer`, report),
    devices,
    launcherSlots,
    timelineClips: stringArray(value.timelineClips),
  };
  if (value.timelineClips !== undefined && !Array.isArray(value.timelineClips)) {
    report(`${path}.timelineClips`, t("migration.timelineReferencesReset"));
  }
  if (instrument) track.instrument = instrument;
  return track;
}

function parseClip(value: unknown, id: string, path: string, report: ReportIssue): Clip | null {
  if (!isRecord(value) || !["audio", "midi", "pattern"].includes(String(value.type))) {
    report(path, t("migration.clipSkipped"));
    return null;
  }
  if (typeof value.trackId !== "string" || value.trackId.length === 0) {
    report(path, t("migration.clipWithoutTrackSkipped"));
    return null;
  }
  const startBeat = finite(value.startBeat, Number.NaN);
  const lengthBeats = finite(value.lengthBeats, Number.NaN);
  if (!Number.isFinite(startBeat) || !Number.isFinite(lengthBeats) || lengthBeats <= 0) {
    report(path, t("migration.clipTimeRangeSkipped"));
    return null;
  }
  const base = {
    id,
    trackId: value.trackId,
    name: text(value.name, "Recovered clip"),
    startBeat: Math.max(0, startBeat),
    lengthBeats,
    loop: bool(value.loop),
  };

  if (value.type === "audio") {
    if (typeof value.sampleId !== "string" || value.sampleId.length === 0) {
      report(path, t("migration.audioClipWithoutSampleSkipped"));
      return null;
    }
    return {
      ...base,
      type: "audio",
      sampleId: value.sampleId,
      offsetBeats: Math.max(0, finite(value.offsetBeats, 0)),
      gainDb: finite(value.gainDb, 0),
      fadeInBeats: Math.max(0, finite(value.fadeInBeats, 0)),
      fadeOutBeats: Math.max(0, finite(value.fadeOutBeats, 0)),
      pitchSemitones: finite(value.pitchSemitones, 0),
    };
  }

  if (value.type === "midi") {
    const notes: Extract<Clip, { type: "midi" }>["notes"] = [];
    if (Array.isArray(value.notes)) {
      value.notes.forEach((note, noteIndex) => {
        const notePath = `${path}.notes[${noteIndex}]`;
        if (!isRecord(note)) {
          report(notePath, t("migration.midiNoteSkipped"));
          return;
        }
        const pitch = finite(note.pitch, Number.NaN);
        const noteStart = finite(note.startBeat, Number.NaN);
        const noteLength = finite(note.lengthBeats, Number.NaN);
        if (![pitch, noteStart, noteLength].every(Number.isFinite) || noteLength <= 0) {
          report(notePath, t("migration.midiNoteSkipped"));
          return;
        }
        notes.push({
          id: text(note.id, `${id}-note-${noteIndex + 1}`),
          pitch: Math.round(Math.max(0, Math.min(127, pitch))),
          startBeat: Math.max(0, noteStart),
          lengthBeats: noteLength,
          velocity: Math.max(0, Math.min(1, finite(note.velocity, 0.8))),
        });
      });
    } else if (value.notes !== undefined) {
      report(`${path}.notes`, t("migration.midiNotesReset"));
    }
    return { ...base, type: "midi", notes };
  }

  const stepCount = value.stepCount === 32 ? 32 : 16;
  if (value.stepCount !== 16 && value.stepCount !== 32) {
    report(`${path}.stepCount`, t("migration.stepCountRecovered"));
  }
  const steps: Extract<Clip, { type: "pattern" }>["steps"] = [];
  if (Array.isArray(value.steps)) {
    value.steps.forEach((row, rowIndex) => {
      if (!Array.isArray(row)) {
        report(`${path}.steps[${rowIndex}]`, t("migration.patternRowRecovered"));
        steps.push([]);
        return;
      }
      steps.push(
        row.slice(0, stepCount).map((step, stepIndex) => {
          if (!isRecord(step)) {
            report(`${path}.steps[${rowIndex}][${stepIndex}]`, t("migration.stepRecovered"));
          }
          const source = isRecord(step) ? step : {};
          return {
            on: bool(source.on),
            velocity: Math.max(0, Math.min(1, finite(source.velocity, 0.8))),
            micro: Math.max(-500, Math.min(500, finite(source.micro, 0))),
          };
        }),
      );
    });
  } else if (value.steps !== undefined) {
    report(`${path}.steps`, t("migration.patternReset"));
  }
  return {
    ...base,
    type: "pattern",
    steps,
    stepCount,
    swing: Math.max(0, Math.min(0.5, finite(value.swing, 0))),
  };
}

function migrateV1ToV2(value: UnknownRecord): UnknownRecord {
  return { ...value, version: 2 };
}

function migrateV2ToV3(value: UnknownRecord): UnknownRecord {
  return {
    ...value,
    version: 3,
    automation: Array.isArray(value.automation) ? value.automation : [],
  };
}

// Append future migrations instead of folding them into older transforms.
const MIGRATIONS: readonly VersionMigration[] = [
  { from: 1, to: 2, apply: migrateV1ToV2 },
  { from: 2, to: 3, apply: migrateV2ToV3 },
];

function applyMigrations(raw: unknown): UnknownRecord {
  if (!isRecord(raw)) {
    throw new ProjectMigrationError(t("migration.invalidRoot"));
  }
  let value = { ...raw };
  const rawVersion = value.version;
  if (
    rawVersion !== undefined &&
    (typeof rawVersion !== "number" || !Number.isInteger(rawVersion))
  ) {
    throw new ProjectMigrationError(
      t("migration.unsupportedVersion", { version: String(rawVersion) }),
    );
  }
  let version = rawVersion === undefined ? 1 : rawVersion;
  if (version < 1 || version > CURRENT_VERSION) {
    throw new ProjectMigrationError(
      t("migration.unsupportedVersion", { version: String(rawVersion) }),
    );
  }
  while (version < CURRENT_VERSION) {
    const migration = MIGRATIONS.find((candidate) => candidate.from === version);
    if (!migration || migration.to !== version + 1) {
      throw new ProjectMigrationError(t("migration.missingVersionMigration", { version }));
    }
    value = migration.apply(value);
    version = migration.to;
  }
  return value;
}

function parseAutomationTarget(
  value: unknown,
  path: string,
  tracks: readonly Track[],
  report: ReportIssue,
): AutomationTarget | null {
  if (!isRecord(value) || typeof value.kind !== "string" || typeof value.trackId !== "string") {
    report(path, t("migration.automationTargetSkipped"));
    return null;
  }
  const track = tracks.find((candidate) => candidate.id === value.trackId);
  if (!track) {
    report(path, t("migration.automationTrackMissing"));
    return null;
  }
  if (value.kind === "trackVolume" || value.kind === "trackPan") {
    return { kind: value.kind, trackId: track.id };
  }
  if (value.kind === "trackSend") {
    if (
      typeof value.sendIndex !== "number" ||
      !Number.isInteger(value.sendIndex) ||
      value.sendIndex < 0 ||
      value.sendIndex >= track.mixer.sends.length
    ) {
      report(path, t("migration.automationSendMissing"));
      return null;
    }
    return { kind: "trackSend", trackId: track.id, sendIndex: value.sendIndex };
  }
  if (
    value.kind === "deviceParam" &&
    typeof value.deviceId === "string" &&
    typeof value.paramId === "string"
  ) {
    const device = track.devices.find((candidate) => candidate.id === value.deviceId);
    if (
      !device ||
      !getSchedulableDeviceParams(device.kind).some((param) => param.id === value.paramId)
    ) {
      report(path, t("migration.automationDeviceMissing"));
      return null;
    }
    return {
      kind: "deviceParam",
      trackId: track.id,
      deviceId: value.deviceId,
      paramId: value.paramId,
    };
  }
  report(path, t("migration.automationTargetUnknown"));
  return null;
}

function parseAutomation(
  value: unknown,
  tracks: readonly Track[],
  report: ReportIssue,
): AutomationLane[] {
  if (!Array.isArray(value)) {
    if (value !== undefined) report("automation", t("migration.automationReset"));
    return [];
  }
  const lanes: AutomationLane[] = [];
  const ids = new Set<string>();
  const targets = new Set<string>();
  value.forEach((candidate, index) => {
    const path = `automation[${index}]`;
    if (!isRecord(candidate)) {
      report(path, t("migration.automationLaneSkipped"));
      return;
    }
    const target = parseAutomationTarget(candidate.target, `${path}.target`, tracks, report);
    if (!target) return;
    const targetKey = automationTargetKey(target);
    if (targets.has(targetKey)) {
      report(`${path}.target`, t("migration.automationDuplicateTargetSkipped"));
      return;
    }
    let id = text(candidate.id, `recovered-automation-${index + 1}`);
    if (ids.has(id)) {
      id = `recovered-automation-${index + 1}`;
      report(`${path}.id`, t("migration.automationLaneIdRecovered", { id }));
    }
    const rawPoints: AutomationPoint[] = [];
    if (Array.isArray(candidate.points)) {
      candidate.points.forEach((point, pointIndex) => {
        if (
          !isRecord(point) ||
          typeof point.beat !== "number" ||
          typeof point.value !== "number" ||
          (point.curve !== "linear" && point.curve !== "hold" && point.curve !== "ease")
        ) {
          report(`${path}.points[${pointIndex}]`, t("migration.automationPointSkipped"));
          return;
        }
        rawPoints.push({ beat: point.beat, value: point.value, curve: point.curve });
      });
    } else if (candidate.points !== undefined) {
      report(`${path}.points`, t("migration.automationPointsReset"));
    }
    lanes.push({ id, target, points: normalizeAutomationPoints(rawPoints) });
    ids.add(id);
    targets.add(targetKey);
  });
  return lanes;
}

/**
 * Manual validation avoids another runtime dependency and, unlike an all-or-
 * nothing schema parser, lets us salvage independent tracks, clips, and notes.
 */
export function migrateWithReport(raw: unknown): MigrationResult {
  const value = applyMigrations(raw);
  const issues: RecoveryIssue[] = [];
  const report: ReportIssue = (path, message) => issues.push({ path, message });
  const trackValues = Array.isArray(value.tracks) ? value.tracks : [];
  if (!Array.isArray(value.tracks)) report("tracks", t("migration.tracksUnrecoverable"));
  const tracks: Track[] = [];
  const trackIds = new Set<string>();
  let hasMaster = false;
  trackValues.forEach((track, index) => {
    const parsed = parseTrack(track, index, report);
    if (!parsed) return;
    if (trackIds.has(parsed.id)) {
      report(`tracks[${index}].id`, t("migration.duplicateTrackSkipped", { id: parsed.id }));
      return;
    }
    if (parsed.type === "master" && hasMaster) {
      report(`tracks[${index}]`, t("migration.duplicateMasterSkipped"));
      return;
    }
    trackIds.add(parsed.id);
    hasMaster ||= parsed.type === "master";
    tracks.push(parsed);
  });
  if (tracks.length === 0) {
    throw new ProjectMigrationError(t("migration.noRecoverableTracks"));
  }

  const clips: Record<string, Clip> = {};
  const clipAliases = new Map<string, string>();
  const clipValues = isRecord(value.clips) ? value.clips : {};
  if (!isRecord(value.clips)) report("clips", t("migration.clipsRecoveredEmpty"));
  Object.entries(clipValues).forEach(([key, candidate], index) => {
    const candidateRecord = isRecord(candidate) ? candidate : null;
    const sourceId =
      candidateRecord && typeof candidateRecord.id === "string" && candidateRecord.id.length > 0
        ? candidateRecord.id
        : key;
    const canonicalId = key.length > 0 ? key : `recovered-clip-${index + 1}`;
    if (sourceId !== canonicalId) {
      report(`clips.${key}.id`, t("migration.clipIdNormalized", { id: canonicalId }));
    }
    if (clips[canonicalId]) {
      report(`clips.${key}`, t("migration.duplicateClipSkipped", { id: canonicalId }));
      return;
    }
    const clip = parseClip(candidate, canonicalId, `clips.${key}`, report);
    if (!clip || !trackIds.has(clip.trackId)) {
      if (clip) report(`clips.${key}`, t("migration.clipMissingTrackSkipped"));
      return;
    }
    clips[canonicalId] = clip;
    clipAliases.set(sourceId, canonicalId);
    clipAliases.set(key, canonicalId);
  });

  for (const track of tracks) {
    track.mixer.sends = track.mixer.sends.filter((send, index) => {
      if (trackIds.has(send.targetTrackId)) return true;
      report(`tracks.${track.id}.mixer.sends[${index}]`, t("migration.sendMissingTrackRemoved"));
      return false;
    });
    const timelineIds: string[] = [];
    for (const rawId of track.timelineClips) {
      const id = clipAliases.get(rawId) ?? rawId;
      if (clips[id]?.trackId === track.id && !timelineIds.includes(id)) {
        timelineIds.push(id);
      } else {
        report(
          `tracks.${track.id}.timelineClips`,
          t("migration.invalidClipReferenceRemoved", { id: rawId }),
        );
      }
    }
    track.timelineClips = timelineIds;
    track.launcherSlots = track.launcherSlots.map((rawId, index) => {
      if (!rawId) return null;
      const id = clipAliases.get(rawId) ?? rawId;
      if (clips[id]?.trackId === track.id) return id;
      report(
        `tracks.${track.id}.launcherSlots[${index}]`,
        t("migration.invalidClipReferenceRemoved", { id: rawId }),
      );
      return null;
    });
    for (const clip of Object.values(clips)) {
      if (
        clip.trackId === track.id &&
        !track.timelineClips.includes(clip.id) &&
        !track.launcherSlots.includes(clip.id)
      ) {
        track.timelineClips.push(clip.id);
      }
    }
  }

  const meta = isRecord(value.meta) ? value.meta : {};
  if (!isRecord(value.meta)) report("meta", t("migration.metaRecovered"));
  const timeSig = Array.isArray(meta.timeSig) ? meta.timeSig : [];
  const key = isRecord(meta.key) ? meta.key : {};
  const scenes: Project["scenes"] = [];
  if (Array.isArray(value.scenes)) {
    value.scenes.forEach((scene, index) => {
      if (!isRecord(scene)) {
        report(`scenes[${index}]`, t("migration.sceneSkipped"));
        return;
      }
      scenes.push({
        id: text(scene.id, `recovered-scene-${index + 1}`),
        name: text(scene.name, `Scene ${index + 1}`),
      });
    });
  }
  const markers: Project["markers"] = [];
  if (Array.isArray(value.markers)) {
    value.markers.forEach((marker, index) => {
      if (!isRecord(marker) || typeof marker.beat !== "number" || !Number.isFinite(marker.beat)) {
        report(`markers[${index}]`, t("migration.markerSkipped"));
        return;
      }
      markers.push({
        id: text(marker.id, `recovered-marker-${index + 1}`),
        beat: Math.max(0, marker.beat),
        name: text(marker.name, `Marker ${index + 1}`),
        color: text(marker.color, "#6b7280"),
      });
    });
  }
  const arrangement = isRecord(value.arrangement) ? value.arrangement : {};
  const automation = parseAutomation(value.automation, tracks, report);
  const now = Date.now();
  const project: Project = {
    id: text(value.id, "recovered-project"),
    version: CURRENT_VERSION,
    meta: {
      title: text(meta.title, "Recovered Project"),
      bpm: Math.max(20, Math.min(300, finite(meta.bpm, 120))),
      timeSig: [
        Math.max(1, Math.round(finite(timeSig[0], 4))),
        Math.max(1, Math.round(finite(timeSig[1], 4))),
      ],
      key: {
        tonic: PITCHES.has(key.tonic as Pitch) ? (key.tonic as Pitch) : "C",
        scale: SCALES.has(key.scale as Scale) ? (key.scale as Scale) : "minor",
      },
      createdAt: Math.max(0, finite(meta.createdAt, now)),
      updatedAt: Math.max(0, finite(meta.updatedAt, now)),
    },
    tracks,
    clips,
    scenes,
    arrangement: { lengthBars: Math.max(4, Math.round(finite(arrangement.lengthBars, 32))) },
    markers,
    automation,
  };
  return { project, recovered: issues.length > 0, issues };
}

export function migrate(raw: unknown): Project {
  return migrateWithReport(raw).project;
}
