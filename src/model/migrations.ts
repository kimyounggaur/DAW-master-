import type { Clip } from "./clip";
import type { Pitch, Project, Scale } from "./project";
import type { DeviceState, Send, Track, TrackMixer, TrackType } from "./track";

export const CURRENT_VERSION = 2 as const;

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
const SCALES = new Set<Scale>(["major", "minor", "dorian", "mixolydian", "phrygian", "lydian", "locrian"]);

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
    report(path, "손상된 장치를 건너뛰었습니다.");
    return null;
  }
  const params: Record<string, number> = {};
  if (isRecord(value.params)) {
    for (const [key, candidate] of Object.entries(value.params)) {
      if (typeof candidate === "number" && Number.isFinite(candidate)) {
        params[key] = candidate;
      } else {
        report(`${path}.params.${key}`, "유효하지 않은 장치 파라미터를 제거했습니다.");
      }
    }
  } else if (value.params !== undefined) {
    report(`${path}.params`, "손상된 장치 파라미터 목록을 초기화했습니다.");
  }
  if (typeof value.id !== "string" || value.id.length === 0) {
    report(`${path}.id`, `누락된 장치 ID를 ${fallbackId}(으)로 복구했습니다.`);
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
    report(path, "손상된 믹서 설정을 기본값으로 복구했습니다.");
  }
  const sends: Send[] = [];
  if (Array.isArray(source.sends)) {
    source.sends.forEach((entry, index) => {
      if (!isRecord(entry) || typeof entry.targetTrackId !== "string" || entry.targetTrackId.length === 0) {
        report(`${path}.sends[${index}]`, "손상된 센드를 건너뛰었습니다.");
        return;
      }
      sends.push({
        targetTrackId: entry.targetTrackId,
        amountDb: finite(entry.amountDb, -12),
        preFader: bool(entry.preFader),
      });
    });
  } else if (source.sends !== undefined) {
    report(`${path}.sends`, "손상된 센드 목록을 초기화했습니다.");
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
    report(path, "손상되었거나 알 수 없는 형식의 트랙을 건너뛰었습니다.");
    return null;
  }
  const type = value.type as TrackType;
  const fallbackId = `recovered-track-${index + 1}`;
  const id = text(value.id, fallbackId);
  if (id === fallbackId && value.id !== fallbackId) {
    report(`${path}.id`, `누락된 트랙 ID를 ${fallbackId}(으)로 복구했습니다.`);
  }
  const devices: DeviceState[] = [];
  if (Array.isArray(value.devices)) {
    value.devices.forEach((device, deviceIndex) => {
      const parsed = parseDevice(device, `${id}-device-${deviceIndex + 1}`, `${path}.devices[${deviceIndex}]`, report);
      if (parsed) devices.push(parsed);
    });
  } else if (value.devices !== undefined) {
    report(`${path}.devices`, "손상된 장치 체인을 초기화했습니다.");
  }
  const instrument = value.instrument === undefined
    ? null
    : parseDevice(value.instrument, `${id}-instrument`, `${path}.instrument`, report);
  const launcherSlots = Array.isArray(value.launcherSlots)
    ? value.launcherSlots.map((slot, slotIndex) => {
        if (slot === null || typeof slot === "string") return slot;
        report(`${path}.launcherSlots[${slotIndex}]`, "손상된 런처 슬롯 참조를 제거했습니다.");
        return null;
      })
    : Array.from({ length: 8 }, () => null);
  if (value.launcherSlots !== undefined && !Array.isArray(value.launcherSlots)) {
    report(`${path}.launcherSlots`, "손상된 런처 슬롯 목록을 초기화했습니다.");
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
    report(`${path}.timelineClips`, "손상된 타임라인 참조 목록을 초기화했습니다.");
  }
  if (instrument) track.instrument = instrument;
  return track;
}

function parseClip(value: unknown, id: string, path: string, report: ReportIssue): Clip | null {
  if (!isRecord(value) || !["audio", "midi", "pattern"].includes(String(value.type))) {
    report(path, "손상되었거나 알 수 없는 형식의 클립을 건너뛰었습니다.");
    return null;
  }
  if (typeof value.trackId !== "string" || value.trackId.length === 0) {
    report(path, "트랙 참조가 없는 클립을 건너뛰었습니다.");
    return null;
  }
  const startBeat = finite(value.startBeat, Number.NaN);
  const lengthBeats = finite(value.lengthBeats, Number.NaN);
  if (!Number.isFinite(startBeat) || !Number.isFinite(lengthBeats) || lengthBeats <= 0) {
    report(path, "시간 범위가 손상된 클립을 건너뛰었습니다.");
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
      report(path, "샘플 참조가 없는 오디오 클립을 건너뛰었습니다.");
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
          report(notePath, "손상된 MIDI 노트를 건너뛰었습니다.");
          return;
        }
        const pitch = finite(note.pitch, Number.NaN);
        const noteStart = finite(note.startBeat, Number.NaN);
        const noteLength = finite(note.lengthBeats, Number.NaN);
        if (![pitch, noteStart, noteLength].every(Number.isFinite) || noteLength <= 0) {
          report(notePath, "손상된 MIDI 노트를 건너뛰었습니다.");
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
      report(`${path}.notes`, "손상된 MIDI 노트 목록을 초기화했습니다.");
    }
    return { ...base, type: "midi", notes };
  }

  const stepCount = value.stepCount === 32 ? 32 : 16;
  if (value.stepCount !== 16 && value.stepCount !== 32) {
    report(`${path}.stepCount`, "지원하지 않는 스텝 수를 16으로 복구했습니다.");
  }
  const steps: Extract<Clip, { type: "pattern" }>["steps"] = [];
  if (Array.isArray(value.steps)) {
    value.steps.forEach((row, rowIndex) => {
      if (!Array.isArray(row)) {
        report(`${path}.steps[${rowIndex}]`, "손상된 패턴 행을 빈 행으로 복구했습니다.");
        steps.push([]);
        return;
      }
      steps.push(row.slice(0, stepCount).map((step, stepIndex) => {
        if (!isRecord(step)) {
          report(`${path}.steps[${rowIndex}][${stepIndex}]`, "손상된 스텝을 기본값으로 복구했습니다.");
        }
        const source = isRecord(step) ? step : {};
        return {
          on: bool(source.on),
          velocity: Math.max(0, Math.min(1, finite(source.velocity, 0.8))),
          micro: Math.max(-500, Math.min(500, finite(source.micro, 0))),
        };
      }));
    });
  } else if (value.steps !== undefined) {
    report(`${path}.steps`, "손상된 패턴을 초기화했습니다.");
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

// Append future migrations instead of folding them into older transforms.
const MIGRATIONS: readonly VersionMigration[] = [
  { from: 1, to: 2, apply: migrateV1ToV2 },
];

function applyMigrations(raw: unknown): UnknownRecord {
  if (!isRecord(raw)) {
    throw new ProjectMigrationError("프로젝트 파일의 최상위 형식이 올바르지 않습니다.");
  }
  let value = { ...raw };
  const rawVersion = value.version;
  if (rawVersion !== undefined && (typeof rawVersion !== "number" || !Number.isInteger(rawVersion))) {
    throw new ProjectMigrationError(`지원하지 않는 프로젝트 버전입니다: ${String(rawVersion)}`);
  }
  let version = rawVersion === undefined ? 1 : rawVersion;
  if (version < 1 || version > CURRENT_VERSION) {
    throw new ProjectMigrationError(`지원하지 않는 프로젝트 버전입니다: ${String(rawVersion)}`);
  }
  while (version < CURRENT_VERSION) {
    const migration = MIGRATIONS.find((candidate) => candidate.from === version);
    if (!migration || migration.to !== version + 1) {
      throw new ProjectMigrationError(`버전 ${version} 마이그레이션을 찾지 못했습니다.`);
    }
    value = migration.apply(value);
    version = migration.to;
  }
  return value;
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
  if (!Array.isArray(value.tracks)) report("tracks", "손상된 트랙 목록을 복구할 수 없습니다.");
  const tracks: Track[] = [];
  const trackIds = new Set<string>();
  let hasMaster = false;
  trackValues.forEach((track, index) => {
    const parsed = parseTrack(track, index, report);
    if (!parsed) return;
    if (trackIds.has(parsed.id)) {
      report(`tracks[${index}].id`, `중복 트랙 ID ${parsed.id}을(를) 건너뛰었습니다.`);
      return;
    }
    if (parsed.type === "master" && hasMaster) {
      report(`tracks[${index}]`, "중복 마스터 트랙을 건너뛰었습니다.");
      return;
    }
    trackIds.add(parsed.id);
    hasMaster ||= parsed.type === "master";
    tracks.push(parsed);
  });
  if (tracks.length === 0) {
    throw new ProjectMigrationError("복구할 수 있는 트랙이 없습니다.");
  }

  const clips: Record<string, Clip> = {};
  const clipAliases = new Map<string, string>();
  const clipValues = isRecord(value.clips) ? value.clips : {};
  if (!isRecord(value.clips)) report("clips", "손상된 클립 사전을 빈 상태로 복구했습니다.");
  Object.entries(clipValues).forEach(([key, candidate], index) => {
    const candidateRecord = isRecord(candidate) ? candidate : null;
    const sourceId = candidateRecord && typeof candidateRecord.id === "string" && candidateRecord.id.length > 0
      ? candidateRecord.id
      : key;
    const canonicalId = key.length > 0 ? key : `recovered-clip-${index + 1}`;
    if (sourceId !== canonicalId) {
      report(`clips.${key}.id`, `클립 ID를 사전 키 ${canonicalId}(으)로 정규화했습니다.`);
    }
    if (clips[canonicalId]) {
      report(`clips.${key}`, `중복 클립 ID ${canonicalId}을(를) 건너뛰었습니다.`);
      return;
    }
    const clip = parseClip(candidate, canonicalId, `clips.${key}`, report);
    if (!clip || !trackIds.has(clip.trackId)) {
      if (clip) report(`clips.${key}`, "존재하지 않는 트랙을 참조한 클립을 건너뛰었습니다.");
      return;
    }
    clips[canonicalId] = clip;
    clipAliases.set(sourceId, canonicalId);
    clipAliases.set(key, canonicalId);
  });

  for (const track of tracks) {
    track.mixer.sends = track.mixer.sends.filter((send, index) => {
      if (trackIds.has(send.targetTrackId)) return true;
      report(`tracks.${track.id}.mixer.sends[${index}]`, "존재하지 않는 트랙으로 향한 센드를 제거했습니다.");
      return false;
    });
    const timelineIds: string[] = [];
    for (const rawId of track.timelineClips) {
      const id = clipAliases.get(rawId) ?? rawId;
      if (clips[id]?.trackId === track.id && !timelineIds.includes(id)) {
        timelineIds.push(id);
      } else {
        report(`tracks.${track.id}.timelineClips`, `유효하지 않은 클립 참조 ${rawId}을(를) 제거했습니다.`);
      }
    }
    track.timelineClips = timelineIds;
    track.launcherSlots = track.launcherSlots.map((rawId, index) => {
      if (!rawId) return null;
      const id = clipAliases.get(rawId) ?? rawId;
      if (clips[id]?.trackId === track.id) return id;
      report(`tracks.${track.id}.launcherSlots[${index}]`, `유효하지 않은 클립 참조 ${rawId}을(를) 제거했습니다.`);
      return null;
    });
    for (const clip of Object.values(clips)) {
      if (clip.trackId === track.id && !track.timelineClips.includes(clip.id) && !track.launcherSlots.includes(clip.id)) {
        track.timelineClips.push(clip.id);
      }
    }
  }

  const meta = isRecord(value.meta) ? value.meta : {};
  if (!isRecord(value.meta)) report("meta", "손상된 프로젝트 정보를 기본값으로 복구했습니다.");
  const timeSig = Array.isArray(meta.timeSig) ? meta.timeSig : [];
  const key = isRecord(meta.key) ? meta.key : {};
  const scenes: Project["scenes"] = [];
  if (Array.isArray(value.scenes)) {
    value.scenes.forEach((scene, index) => {
      if (!isRecord(scene)) {
        report(`scenes[${index}]`, "손상된 장면을 건너뛰었습니다.");
        return;
      }
      scenes.push({ id: text(scene.id, `recovered-scene-${index + 1}`), name: text(scene.name, `Scene ${index + 1}`) });
    });
  }
  const markers: Project["markers"] = [];
  if (Array.isArray(value.markers)) {
    value.markers.forEach((marker, index) => {
      if (!isRecord(marker) || typeof marker.beat !== "number" || !Number.isFinite(marker.beat)) {
        report(`markers[${index}]`, "손상된 마커를 건너뛰었습니다.");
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
        tonic: PITCHES.has(key.tonic as Pitch) ? key.tonic as Pitch : "C",
        scale: SCALES.has(key.scale as Scale) ? key.scale as Scale : "minor",
      },
      createdAt: Math.max(0, finite(meta.createdAt, now)),
      updatedAt: Math.max(0, finite(meta.updatedAt, now)),
    },
    tracks,
    clips,
    scenes,
    arrangement: { lengthBars: Math.max(4, Math.round(finite(arrangement.lengthBars, 32))) },
    markers,
  };
  return { project, recovered: issues.length > 0, issues };
}

export function migrate(raw: unknown): Project {
  return migrateWithReport(raw).project;
}
