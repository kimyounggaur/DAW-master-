import type { AudioClip, Clip, MidiClip, PatternClip } from "@/model/clip";
import { beatsToSeconds } from "@/model/time";
import { useLauncherStore, type ActiveLaunch } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { engine } from "./engine";
import { getOrCreateInstrument } from "./instruments/hosting";
import { currentGeneration } from "./playbackSession";
import {
  scheduleDedupe,
  type ScheduleReservationOptions,
} from "./scheduleDedupe";
import { addProducer, type ScheduleSegmentContext } from "./scheduler";
import { getOrCreateTrackNode } from "./tracks/trackGraph";
import {
  panic,
  panicTrack,
  panicTrackFrom,
  registerVoice,
} from "./voiceManager";

type Cleanup = () => void;
type ClipSource = "timeline" | "launcher";

interface ClipOccurrence {
  readonly startBeat: number;
  readonly index: number;
  readonly owner: string;
}

interface ScheduleScope {
  readonly generation: number;
  readonly loopCycle: number;
  readonly source: ClipSource;
}

function eventOccurrence(scope: ScheduleScope, occurrence: ClipOccurrence): string {
  return `${scope.loopCycle}:${occurrence.index}`;
}

function reserveClipEvent(
  trackId: string,
  clipId: string,
  scope: ScheduleScope,
  occurrence: ClipOccurrence,
  eventId: string,
  scheduledAt: number,
  options?: ScheduleReservationOptions,
) {
  return scheduleDedupe.reserve(
    {
      generation: scope.generation,
      source: scope.source,
      owner: `${clipId}:${occurrence.owner}`,
      event: `${eventOccurrence(scope, occurrence)}:${eventId}`,
      track: trackId,
    },
    scheduledAt,
    options,
  );
}

export function installClipScheduler(): Cleanup {
  return addProducer(
    (
      fromBeat,
      toBeat,
      beatToCtxTime,
      segment?: Readonly<ScheduleSegmentContext>,
    ) => {
      const ctx = engine.ctx;
      if (!ctx) return;

      const generation = segment?.generation ?? currentGeneration();
      const loopCycle = segment?.loopCycle ?? 0;
      const rawFromBeat = segment?.rawFromBeat ?? fromBeat;
      const rawToBeat = segment?.rawToBeat ?? toBeat;
      const rawBeatOffset = segment?.rawBeatOffset ?? 0;
      const project = useProjectStore.getState().project;
      const launcher = useLauncherStore.getState();

      for (const track of project.tracks) {
        for (const clipId of track.timelineClips) {
          const clip = project.clips[clipId];
          if (!clip) continue;
          scheduleClipOccurrence(
            track.id,
            clip,
            { startBeat: clip.startBeat, index: 0, owner: clip.id },
            fromBeat,
            toBeat,
            beatToCtxTime,
            { generation, loopCycle, source: "timeline" },
          );
        }

        scheduleLauncherTrack(
          track.id,
          project.clips,
          launcher,
          rawFromBeat,
          rawToBeat,
          rawBeatOffset,
          beatToCtxTime,
          generation,
          loopCycle,
        );
      }
    },
  );
}

function scheduleLauncherTrack(
  trackId: string,
  clips: Readonly<Record<string, Clip>>,
  launcher: ReturnType<typeof useLauncherStore.getState>,
  rawFromBeat: number,
  rawToBeat: number,
  rawBeatOffset: number,
  beatToCtxTime: (beat: number) => number,
  generation: number,
  loopCycle: number,
): void {
  const pending = launcher.pending[trackId];
  const active = launcher.active[trackId] ?? null;

  if (pending && pending.launchAtBeat <= rawToBeat) {
    const switchRawBeat = pending.launchAtBeat;
    const switchBeat = switchRawBeat - rawBeatOffset;
    if (active && switchRawBeat > rawFromBeat) {
      scheduleLauncherWindow(
        trackId,
        clips,
        active,
        rawFromBeat,
        Math.min(rawToBeat, switchRawBeat),
        rawBeatOffset,
        beatToCtxTime,
        generation,
        loopCycle,
      );
    }

    const planned = pending.clipId === null
      ? null
      : {
          clipId: pending.clipId,
          launchedAtBeat: switchRawBeat,
          launchId: pending.launchId,
        };

    // Scheduling runs ahead of playback. Keep the pending intent visible and
    // replaceable until its boundary is actually audible.
    if (beatToCtxTime(switchBeat) <= engine.currentTime + 1e-6) {
      launcher.setActive(trackId, planned);
      launcher.setPending(trackId, null);
    }

    // A switch exactly at this end-exclusive boundary belongs to the next segment.
    if (!planned || switchRawBeat >= rawToBeat) return;
    scheduleLauncherWindow(
      trackId,
      clips,
      planned,
      Math.max(rawFromBeat, switchRawBeat),
      rawToBeat,
      rawBeatOffset,
      beatToCtxTime,
      generation,
      loopCycle,
    );
    return;
  }

  if (active) {
    scheduleLauncherWindow(
      trackId,
      clips,
      active,
      rawFromBeat,
      rawToBeat,
      rawBeatOffset,
      beatToCtxTime,
      generation,
      loopCycle,
    );
  }
}

function scheduleLauncherWindow(
  trackId: string,
  clips: Readonly<Record<string, Clip>>,
  launch: ActiveLaunch,
  rawFromBeat: number,
  rawToBeat: number,
  rawBeatOffset: number,
  beatToCtxTime: (beat: number) => number,
  generation: number,
  loopCycle: number,
): void {
  const clip = clips[launch.clipId];
  if (!clip || !Number.isFinite(clip.lengthBeats) || clip.lengthBeats <= 0) return;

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
    scheduleClipOccurrence(
      trackId,
      clip,
      {
        startBeat: occurrenceStartRaw - rawBeatOffset,
        index,
        owner: launch.launchId,
      },
      windowStartRaw - rawBeatOffset,
      rawToBeat - rawBeatOffset,
      beatToCtxTime,
      { generation, loopCycle, source: "launcher" },
    );
  }
}

function scheduleClipOccurrence(
  trackId: string,
  clip: Clip,
  occurrence: ClipOccurrence,
  fromBeat: number,
  toBeat: number,
  beatToCtxTime: (beat: number) => number,
  scope: ScheduleScope,
): void {
  const clipEnd = occurrence.startBeat + clip.lengthBeats;
  if (clipEnd <= fromBeat || occurrence.startBeat >= toBeat) return;

  const localFrom = Math.max(0, fromBeat - occurrence.startBeat);
  const localTo = Math.min(clip.lengthBeats, toBeat - occurrence.startBeat);

  if (clip.type === "pattern") {
    scheduleStepEvents(
      trackId,
      clip,
      occurrence,
      localFrom,
      localTo,
      beatToCtxTime,
      scope,
    );
  } else if (clip.type === "midi") {
    scheduleMidiEvents(
      trackId,
      clip,
      occurrence,
      localFrom,
      localTo,
      beatToCtxTime,
      scope,
    );
  } else {
    scheduleAudioEvent(trackId, clip, occurrence, beatToCtxTime, scope);
  }
}

function scheduleStepEvents(
  trackId: string,
  clip: PatternClip,
  occurrence: ClipOccurrence,
  localFrom: number,
  localTo: number,
  beatToCtxTime: (beat: number) => number,
  scope: ScheduleScope,
): void {
  const inst = getOrCreateInstrument(trackId);
  if (!inst || inst.kind !== "drumSampler") return;

  const stepDuration = 4 / clip.stepCount;
  const startStep = Math.floor(localFrom / stepDuration);
  const endStep = Math.ceil(localTo / stepDuration);
  for (let step = startStep; step < endStep; step += 1) {
    const stepStart = step * stepDuration;
    if (stepStart < localFrom || stepStart >= localTo) continue;

    const swungOffset = step % 2 === 1 ? clip.swing * stepDuration : 0;
    const absoluteBeat = occurrence.startBeat + stepStart + swungOffset;
    for (let row = 0; row < clip.steps.length; row += 1) {
      const stepData = clip.steps[row]?.[step];
      if (!stepData?.on) continue;

      const when = beatToCtxTime(absoluteBeat) + stepData.micro / 1_000;
      const token = reserveClipEvent(
        trackId,
        clip.id,
        scope,
        occurrence,
        `step:${step}:row:${row}`,
        when,
      );
      if (!token) continue;

      try {
        inst.impl.trigger(row, stepData.velocity, when);
      } catch (error) {
        scheduleDedupe.release(token);
        throw error;
      }
    }
  }
}

function scheduleMidiEvents(
  trackId: string,
  clip: MidiClip,
  occurrence: ClipOccurrence,
  localFrom: number,
  localTo: number,
  beatToCtxTime: (beat: number) => number,
  scope: ScheduleScope,
): void {
  const inst = getOrCreateInstrument(trackId);
  if (!inst || inst.kind !== "simpleSynth") return;

  for (let index = 0; index < clip.notes.length; index += 1) {
    const note = clip.notes[index];
    if (!note || note.startBeat < localFrom || note.startBeat >= localTo) continue;

    const absoluteStart = occurrence.startBeat + note.startBeat;
    const absoluteEnd = absoluteStart + note.lengthBeats;
    const whenOn = beatToCtxTime(absoluteStart);
    const token = reserveClipEvent(
      trackId,
      clip.id,
      scope,
      occurrence,
      `note:${index}`,
      whenOn,
    );
    if (!token) continue;

    try {
      inst.impl.noteOn(note.pitch, note.velocity, whenOn);
      inst.impl.noteOff(note.pitch, beatToCtxTime(absoluteEnd));
    } catch (error) {
      scheduleDedupe.release(token);
      throw error;
    }
  }
}

function scheduleAudioEvent(
  trackId: string,
  clip: AudioClip,
  occurrence: ClipOccurrence,
  beatToCtxTime: (beat: number) => number,
  scope: ScheduleScope,
): void {
  const ctx = engine.ctx;
  if (!ctx || !getOrCreateTrackNode(trackId)) return;

  const bpm = useProjectStore.getState().project.meta.bpm;
  const when = beatToCtxTime(occurrence.startBeat);
  const duration = beatsToSeconds(clip.lengthBeats, bpm);
  const token = reserveClipEvent(
    trackId,
    clip.id,
    scope,
    occurrence,
    "audio",
    when,
    { pending: true },
  );
  if (!token) return;

  void (async () => {
    try {
      const { getDecodedSample } = await import("@/storage/opfs");
      if (!scheduleDedupe.isTokenCurrent(token)) return;

      const buffer = await getDecodedSample(clip.sampleId);
      if (!scheduleDedupe.isTokenCurrent(token)) return;
      if (!buffer || engine.ctx !== ctx) {
        scheduleDedupe.release(token);
        return;
      }

      const trackNode = getOrCreateTrackNode(trackId);
      if (!trackNode) {
        scheduleDedupe.release(token);
        return;
      }
      if (!scheduleDedupe.resolve(token, when + duration)) return;

      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buffer;
      gain.gain.value = Math.pow(10, clip.gainDb / 20);
      source.connect(gain).connect(trackNode.input);

      const voice = registerVoice({
        source,
        gain,
        owner: {
          kind: "audio-clip",
          trackId,
          id: `${clip.id}:${occurrence.owner}:${occurrence.index}`,
        },
        startsAt: when,
        endsAt: when + duration,
      });

      try {
        source.start(
          when,
          beatsToSeconds(clip.offsetBeats, bpm),
          duration,
        );
      } catch (error) {
        scheduleDedupe.release(token);
        voice.stop();
        throw error;
      }
    } catch (error) {
      scheduleDedupe.release(token);
      console.error("Failed to schedule audio clip", error);
    }
  })();
}

/** Compatibility hook used by transport resync while lifecycle ownership migrates. */
export function clearAudioPlayback(): void {
  scheduleDedupe.clear();
  panic();
}

/** Invalidate lookahead work before an immediate launcher replacement or stop. */
export function invalidateLauncherPlayback(trackIds: readonly string[]): void {
  const uniqueTrackIds = new Set(trackIds);
  if (uniqueTrackIds.size === 0) return;

  for (const trackId of uniqueTrackIds) {
    scheduleDedupe.clearTrack(trackId);
    panicTrack(trackId);
  }
}

/** Cancel only obsolete lookahead work, preserving voices already sounding. */
export function invalidateLauncherLookahead(
  trackId: string,
  fromCtxTime: number,
): void {
  scheduleDedupe.clearTrackFrom(trackId, fromCtxTime);
  panicTrackFrom(trackId, fromCtxTime);
}
