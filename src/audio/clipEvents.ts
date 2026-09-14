import type { AudioClip, Clip, MidiClip, PatternClip } from "@/model/clip";
import type { Project } from "@/model/project";

export type ClipEventSource = "timeline" | "launcher";

export interface ClipEventOccurrence {
  readonly startBeat: number;
  readonly index: number;
  readonly owner: string;
}

interface BaseClipEvent {
  readonly trackId: string;
  readonly clipId: string;
  readonly source: ClipEventSource;
  readonly occurrence: ClipEventOccurrence;
  readonly eventId: string;
  readonly beat: number;
}

export interface DrumScheduledEvent extends BaseClipEvent {
  readonly kind: "drum";
  readonly row: number;
  readonly velocity: number;
  readonly timeOffsetSeconds: number;
}

export interface NoteScheduledEvent extends BaseClipEvent {
  readonly kind: "note";
  readonly endBeat: number;
  readonly pitch: number;
  readonly velocity: number;
}

export interface AudioScheduledEvent extends BaseClipEvent {
  readonly kind: "audio";
  readonly clip: AudioClip;
  readonly localFromBeat: number;
  readonly localToBeat: number;
  readonly hardStopBeat?: number;
}

export interface MetronomeScheduledEvent {
  readonly kind: "metronome";
  readonly eventId: string;
  readonly beat: number;
  readonly accent: boolean;
}

export type ScheduledEvent =
  | DrumScheduledEvent
  | NoteScheduledEvent
  | AudioScheduledEvent
  | MetronomeScheduledEvent;

export interface LauncherEventLaunch {
  readonly clipId: string;
  readonly launchedAtBeat: number;
  readonly launchId: string;
}

export interface LauncherEventPending {
  readonly clipId: string | null;
  readonly launchAtBeat: number;
  readonly launchId: string;
}

/** Raw-beat launcher snapshot supplied by the realtime lookahead scheduler. */
export interface LauncherEventState {
  readonly active: Readonly<Record<string, LauncherEventLaunch | null>>;
  readonly pending: Readonly<Record<string, LauncherEventPending | null>>;
  readonly rawFromBeat: number;
  readonly rawToBeat: number;
  readonly rawBeatOffset: number;
}

export interface CollectEventsOptions {
  readonly includeLauncher: boolean;
  readonly includeMetronome: boolean;
  /** Omit for an offline scene-by-scene launcher expansion. */
  readonly launcher?: LauncherEventState;
}

interface OccurrenceWindow {
  readonly trackId: string;
  readonly clip: Clip;
  readonly occurrence: ClipEventOccurrence;
  readonly fromBeat: number;
  readonly toBeat: number;
  readonly source: ClipEventSource;
  readonly hardStopBeat?: number;
}

function collectOccurrence(
  target: ScheduledEvent[],
  window: OccurrenceWindow,
): void {
  const { clip, occurrence, fromBeat, toBeat } = window;
  const clipEnd = occurrence.startBeat + clip.lengthBeats;
  if (
    !Number.isFinite(clip.lengthBeats) ||
    clip.lengthBeats <= 0 ||
    clipEnd <= fromBeat ||
    occurrence.startBeat >= toBeat
  ) {
    return;
  }

  const localFromBeat = Math.max(0, fromBeat - occurrence.startBeat);
  const localToBeat = Math.min(
    clip.lengthBeats,
    toBeat - occurrence.startBeat,
  );

  if (clip.type === "pattern") {
    collectPatternEvents(target, window, clip, localFromBeat, localToBeat);
    return;
  }
  if (clip.type === "midi") {
    collectMidiEvents(target, window, clip, localFromBeat, localToBeat);
    return;
  }

  target.push({
    kind: "audio",
    trackId: window.trackId,
    clipId: clip.id,
    source: window.source,
    occurrence,
    eventId: "audio",
    beat: occurrence.startBeat + localFromBeat,
    clip,
    localFromBeat,
    localToBeat,
    ...(window.hardStopBeat === undefined
      ? {}
      : { hardStopBeat: window.hardStopBeat }),
  });
}

function collectPatternEvents(
  target: ScheduledEvent[],
  window: OccurrenceWindow,
  clip: PatternClip,
  localFromBeat: number,
  localToBeat: number,
): void {
  const stepDuration = 4 / clip.stepCount;
  const startStep = Math.floor(localFromBeat / stepDuration);
  const endStep = Math.ceil(localToBeat / stepDuration);
  for (let step = startStep; step < endStep; step += 1) {
    const stepStart = step * stepDuration;
    if (stepStart < localFromBeat || stepStart >= localToBeat) continue;
    const swungOffset = step % 2 === 1 ? clip.swing * stepDuration : 0;
    const beat = window.occurrence.startBeat + stepStart + swungOffset;
    for (let row = 0; row < clip.steps.length; row += 1) {
      const stepData = clip.steps[row]?.[step];
      if (!stepData?.on) continue;
      target.push({
        kind: "drum",
        trackId: window.trackId,
        clipId: clip.id,
        source: window.source,
        occurrence: window.occurrence,
        eventId: `step:${step}:row:${row}`,
        beat,
        row,
        velocity: stepData.velocity,
        timeOffsetSeconds: stepData.micro / 1_000,
      });
    }
  }
}

function collectMidiEvents(
  target: ScheduledEvent[],
  window: OccurrenceWindow,
  clip: MidiClip,
  localFromBeat: number,
  localToBeat: number,
): void {
  for (let index = 0; index < clip.notes.length; index += 1) {
    const note = clip.notes[index];
    if (
      !note ||
      note.startBeat < localFromBeat ||
      note.startBeat >= localToBeat
    ) {
      continue;
    }
    const beat = window.occurrence.startBeat + note.startBeat;
    target.push({
      kind: "note",
      trackId: window.trackId,
      clipId: clip.id,
      source: window.source,
      occurrence: window.occurrence,
      eventId: `note:${index}`,
      beat,
      endBeat: beat + note.lengthBeats,
      pitch: note.pitch,
      velocity: note.velocity,
    });
  }
}

function collectLauncherWindow(
  target: ScheduledEvent[],
  project: Project,
  trackId: string,
  launch: LauncherEventLaunch,
  rawFromBeat: number,
  rawToBeat: number,
  rawBeatOffset: number,
  hardStopRawBeat?: number,
): void {
  const clip = project.clips[launch.clipId];
  if (!clip || !Number.isFinite(clip.lengthBeats) || clip.lengthBeats <= 0) {
    return;
  }
  const windowStartRaw = Math.max(rawFromBeat, launch.launchedAtBeat);
  if (windowStartRaw >= rawToBeat) return;
  const firstOccurrence = Math.max(
    0,
    Math.floor((windowStartRaw - launch.launchedAtBeat) / clip.lengthBeats),
  );
  const lastOccurrence = Math.floor(
    (rawToBeat - launch.launchedAtBeat - Number.EPSILON) / clip.lengthBeats,
  );
  for (let index = firstOccurrence; index <= lastOccurrence; index += 1) {
    const occurrenceStartRaw = launch.launchedAtBeat + index * clip.lengthBeats;
    collectOccurrence(target, {
      trackId,
      clip,
      occurrence: {
        startBeat: occurrenceStartRaw - rawBeatOffset,
        index,
        owner: launch.launchId,
      },
      fromBeat: windowStartRaw - rawBeatOffset,
      toBeat: rawToBeat - rawBeatOffset,
      source: "launcher",
      ...(hardStopRawBeat === undefined
        ? {}
        : { hardStopBeat: hardStopRawBeat - rawBeatOffset }),
    });
  }
}

function collectRealtimeLauncherEvents(
  target: ScheduledEvent[],
  project: Project,
  launcher: LauncherEventState,
): void {
  for (const track of project.tracks) {
    const pending = launcher.pending[track.id];
    const active = launcher.active[track.id] ?? null;
    if (pending && pending.launchAtBeat <= launcher.rawToBeat) {
      const switchRawBeat = pending.launchAtBeat;
      if (active && switchRawBeat > launcher.rawFromBeat) {
        collectLauncherWindow(
          target,
          project,
          track.id,
          active,
          launcher.rawFromBeat,
          Math.min(launcher.rawToBeat, switchRawBeat),
          launcher.rawBeatOffset,
          switchRawBeat,
        );
      }
      if (pending.clipId !== null && switchRawBeat < launcher.rawToBeat) {
        collectLauncherWindow(
          target,
          project,
          track.id,
          {
            clipId: pending.clipId,
            launchedAtBeat: switchRawBeat,
            launchId: pending.launchId,
          },
          Math.max(launcher.rawFromBeat, switchRawBeat),
          launcher.rawToBeat,
          launcher.rawBeatOffset,
        );
      }
      continue;
    }
    if (active) {
      collectLauncherWindow(
        target,
        project,
        track.id,
        active,
        launcher.rawFromBeat,
        launcher.rawToBeat,
        launcher.rawBeatOffset,
      );
    }
  }
}

function collectOfflineLauncherEvents(
  target: ScheduledEvent[],
  project: Project,
  fromBeat: number,
  toBeat: number,
): void {
  const beatsPerScene = Math.max(1, project.meta.timeSig[0]);
  const slotCount = project.tracks.reduce(
    (maximum, track) => Math.max(maximum, track.launcherSlots.length),
    project.scenes.length,
  );
  for (let sceneIndex = 0; sceneIndex < slotCount; sceneIndex += 1) {
    const sceneStart = sceneIndex * beatsPerScene;
    const sceneEnd = sceneStart + beatsPerScene;
    if (sceneEnd <= fromBeat || sceneStart >= toBeat) continue;
    for (const track of project.tracks) {
      const clipId = track.launcherSlots[sceneIndex];
      const clip = clipId ? project.clips[clipId] : undefined;
      if (!clip || clip.lengthBeats <= 0) continue;
      const first = Math.max(
        0,
        Math.floor((Math.max(fromBeat, sceneStart) - sceneStart) / clip.lengthBeats),
      );
      const last = Math.floor(
        (Math.min(toBeat, sceneEnd) - sceneStart - Number.EPSILON) /
          clip.lengthBeats,
      );
      for (let index = first; index <= last; index += 1) {
        collectOccurrence(target, {
          trackId: track.id,
          clip,
          occurrence: {
            startBeat: sceneStart + index * clip.lengthBeats,
            index,
            owner: `scene:${sceneIndex}:${clip.id}`,
          },
          fromBeat: Math.max(fromBeat, sceneStart),
          toBeat: Math.min(toBeat, sceneEnd),
          source: "launcher",
          hardStopBeat: sceneEnd,
        });
      }
    }
  }
}

function compareEvents(left: ScheduledEvent, right: ScheduledEvent): number {
  if (left.beat !== right.beat) return left.beat - right.beat;
  const leftTrack = left.kind === "metronome" ? "" : left.trackId;
  const rightTrack = right.kind === "metronome" ? "" : right.trackId;
  return (
    leftTrack.localeCompare(rightTrack) ||
    left.kind.localeCompare(right.kind) ||
    left.eventId.localeCompare(right.eventId)
  );
}

/** Pure project/launcher conversion shared by realtime scheduling and bounce. */
export function collectEvents(
  project: Project,
  fromBeat: number,
  toBeat: number,
  options: CollectEventsOptions,
): ScheduledEvent[] {
  if (!Number.isFinite(fromBeat) || !Number.isFinite(toBeat) || toBeat <= fromBeat) {
    return [];
  }
  const events: ScheduledEvent[] = [];
  for (const track of project.tracks) {
    for (const clipId of track.timelineClips) {
      const clip = project.clips[clipId];
      if (!clip) continue;
      collectOccurrence(events, {
        trackId: track.id,
        clip,
        occurrence: { startBeat: clip.startBeat, index: 0, owner: clip.id },
        fromBeat,
        toBeat,
        source: "timeline",
      });
    }
  }

  if (options.includeLauncher) {
    if (options.launcher) {
      collectRealtimeLauncherEvents(events, project, options.launcher);
    } else {
      collectOfflineLauncherEvents(events, project, fromBeat, toBeat);
    }
  }

  if (options.includeMetronome) {
    const beatsPerBar = Math.max(1, project.meta.timeSig[0]);
    const firstBeat = Math.ceil(fromBeat * 1e6) / 1e6;
    for (let beat = Math.ceil(firstBeat); beat < toBeat; beat += 1) {
      events.push({
        kind: "metronome",
        eventId: `beat:${Math.round(beat * 1e6)}`,
        beat,
        accent: beat % beatsPerBar === 0,
      });
    }
  }

  return events.sort(compareEvents);
}
