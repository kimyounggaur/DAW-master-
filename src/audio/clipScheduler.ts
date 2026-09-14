import type { AudioClip, Clip, MidiClip, PatternClip } from "@/model/clip";
import { getDecodedSample, getDecodedSampleSync } from "@/storage/opfs";
import { useLauncherStore, type ActiveLaunch } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import {
  clipEnvelopeGainAt,
  computeAudioClipWindow,
  computeClipFadeDurations,
  MIN_CLIP_EDGE_FADE_SECONDS,
  type AudioClipWindow,
} from "./clipPlaybackMath";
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
  cancelAndHoldAtTime,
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

interface LauncherAudioVoice {
  readonly trackId: string;
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  readonly voice: ReturnType<typeof registerVoice>;
  readonly startsAt: number;
  endsAt: number;
}

const launcherAudioVoices = new Set<LauncherAudioVoice>();

function minimumDefinedTime(
  first: number | undefined,
  second: number | undefined,
): number | undefined {
  if (first === undefined) return second;
  if (second === undefined) return first;
  return Math.min(first, second);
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
      clipId,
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
      const switchCtxTime = beatToCtxTime(switchBeat);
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
        switchCtxTime,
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
  hardStopCtxTime?: number,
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
      hardStopCtxTime,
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
  hardStopCtxTime?: number,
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
    scheduleAudioEvent(
      trackId,
      clip,
      occurrence,
      localFrom,
      localTo,
      beatToCtxTime,
      scope,
      hardStopCtxTime,
    );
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
  localFrom: number,
  localTo: number,
  beatToCtxTime: (beat: number) => number,
  scope: ScheduleScope,
  launcherHardStopCtxTime?: number,
): void {
  const ctx = engine.ctx;
  if (!ctx) return;

  const bpm = useProjectStore.getState().project.meta.bpm;
  const buffer = getDecodedSampleSync(clip.sampleId);
  if (!buffer) {
    // A Promise continuation is too late to join the window that requested it.
    // Warm the shared cache and let a later scheduler window retry synchronously.
    void getDecodedSample(clip.sampleId).catch((error: unknown) => {
      console.error("Failed to warm audio clip sample", error);
    });
    return;
  }

  const trackNode = getOrCreateTrackNode(trackId);
  if (!trackNode) return;

  const transportLoop = useTransportStore.getState().loop;
  const hasLoopBoundary =
    transportLoop.enabled &&
    Number.isFinite(transportLoop.startBeat) &&
    Number.isFinite(transportLoop.endBeat) &&
    transportLoop.endBeat > transportLoop.startBeat;
  const loopHardStopCtxTime = hasLoopBoundary
    ? beatToCtxTime(transportLoop.endBeat)
    : undefined;
  const hardStopCtxTime = minimumDefinedTime(
    loopHardStopCtxTime,
    launcherHardStopCtxTime,
  );
  const windowStartBeat = occurrence.startBeat + localFrom;
  const playback = computeAudioClipWindow({
    bpm,
    clipLengthBeats: clip.lengthBeats,
    clipOffsetBeats: clip.offsetBeats,
    pitchSemitones: clip.pitchSemitones,
    windowLocalFromBeat: localFrom,
    windowLocalToBeat: localTo,
    windowStartCtxTime: beatToCtxTime(windowStartBeat),
    nowCtxTime: ctx.currentTime,
    bufferDurationSeconds: buffer.duration,
    ...(hardStopCtxTime === undefined ? {} : { hardStopCtxTime }),
  });
  if (!playback) return;

  const token = reserveClipEvent(
    trackId,
    clip.id,
    scope,
    occurrence,
    "audio",
    playback.startsAt,
    { retainUntil: playback.endsAt },
  );
  if (!token) return;

  let source: AudioBufferSourceNode | null = null;
  let gain: GainNode | null = null;
  let voice: ReturnType<typeof registerVoice> | null = null;
  let trackedLauncherVoice: LauncherAudioVoice | null = null;
  try {
    source = ctx.createBufferSource();
    gain = ctx.createGain();
    source.buffer = buffer;
    source.playbackRate.setValueAtTime(
      playback.playbackRate,
      playback.startsAt,
    );
    scheduleClipGainEnvelope(gain.gain, clip, bpm, playback);
    source.connect(gain).connect(trackNode.input);

    voice = registerVoice({
      source,
      gain,
      owner: {
        kind: "audio-clip",
        trackId,
        clipId: clip.id,
        id: `${clip.id}:${occurrence.owner}:${occurrence.index}`,
      },
      startsAt: playback.startsAt,
      endsAt: playback.endsAt,
      cleanup: () => {
        if (trackedLauncherVoice) {
          launcherAudioVoices.delete(trackedLauncherVoice);
        }
      },
    });
    if (scope.source === "launcher") {
      trackedLauncherVoice = {
        trackId,
        source,
        gain,
        voice,
        startsAt: playback.startsAt,
        endsAt: playback.endsAt,
      };
      launcherAudioVoices.add(trackedLauncherVoice);
    }
    source.start(
      playback.startsAt,
      playback.sourceOffsetSeconds,
      playback.sourceDurationSeconds,
    );
    // Explicitly cap every source. In particular, a slow varispeed source must
    // never bleed through a transport-loop wrap.
    source.stop(playback.endsAt);
  } catch (error) {
    scheduleDedupe.release(token);
    if (voice) {
      voice.abort();
    } else {
      try {
        source?.stop(ctx.currentTime);
      } catch {
        // A source that failed before start may reject stop as well.
      }
      source?.disconnect();
      gain?.disconnect();
    }
    console.error("Failed to schedule audio clip", error);
  }
}

function scheduleClipGainEnvelope(
  param: AudioParam,
  clip: Readonly<AudioClip>,
  bpm: number,
  playback: Readonly<AudioClipWindow>,
): void {
  const duration = playback.endsAt - playback.startsAt;
  if (duration <= 0) return;

  const clipGain = Number.isFinite(clip.gainDb)
    ? 10 ** (clip.gainDb / 20)
    : 1;
  const fades = computeClipFadeDurations(
    clip.fadeInBeats,
    clip.fadeOutBeats,
    bpm,
    playback.envelopeDurationSeconds,
    playback.playbackRate,
  );
  const edgeFade = Math.min(MIN_CLIP_EDGE_FADE_SECONDS, duration / 2);
  const relativePoints = new Set<number>([
    edgeFade,
    Math.max(0, duration - edgeFade),
  ]);

  const fadeInRemaining = fades.fadeInSeconds - playback.envelopeElapsedSeconds;
  if (fadeInRemaining > edgeFade && fadeInRemaining < duration - edgeFade) {
    relativePoints.add(fadeInRemaining);
  }
  const fadeOutStart =
    playback.envelopeDurationSeconds -
    fades.fadeOutSeconds -
    playback.envelopeElapsedSeconds;
  if (fadeOutStart > edgeFade && fadeOutStart < duration - edgeFade) {
    relativePoints.add(fadeOutStart);
  }

  param.cancelScheduledValues(playback.startsAt);
  param.setValueAtTime(0, playback.startsAt);
  for (const relativeTime of [...relativePoints].sort((a, b) => a - b)) {
    const envelopeTime = playback.envelopeElapsedSeconds + relativeTime;
    const multiplier = clipEnvelopeGainAt(
      envelopeTime,
      playback.envelopeDurationSeconds,
      fades,
    );
    param.linearRampToValueAtTime(
      clipGain * multiplier,
      playback.startsAt + relativeTime,
    );
  }
  param.linearRampToValueAtTime(0, playback.endsAt);
}

function capLauncherAudioVoicesAt(
  trackId: string,
  boundaryCtxTime: number,
): void {
  if (!Number.isFinite(boundaryCtxTime)) return;
  const now = engine.currentTime;

  for (const scheduled of launcherAudioVoices) {
    if (
      scheduled.trackId !== trackId ||
      scheduled.startsAt >= boundaryCtxTime ||
      scheduled.endsAt <= boundaryCtxTime
    ) {
      continue;
    }

    const fadeStart = Math.max(
      now,
      boundaryCtxTime - MIN_CLIP_EDGE_FADE_SECONDS,
    );
    cancelAndHoldAtTime(scheduled.gain.gain, fadeStart);
    scheduled.gain.gain.linearRampToValueAtTime(0, boundaryCtxTime);
    try {
      // A later stop() call replaces the source's previously scheduled natural
      // end, allowing an already-audible long clip to obey a newly queued switch.
      scheduled.source.stop(boundaryCtxTime);
      scheduled.voice.updateEndsAt(boundaryCtxTime);
      scheduled.endsAt = boundaryCtxTime;
    } catch {
      scheduled.voice.abort();
      launcherAudioVoices.delete(scheduled);
    }
  }
}

/** Compatibility hook used by transport resync while lifecycle ownership migrates. */
export function clearAudioPlayback(): void {
  scheduleDedupe.clear();
  panic();
  launcherAudioVoices.clear();
}

/** Invalidate lookahead work before an immediate launcher replacement or stop. */
export function invalidateLauncherPlayback(trackIds: readonly string[]): void {
  const uniqueTrackIds = new Set(trackIds);
  if (uniqueTrackIds.size === 0) return;

  for (const trackId of uniqueTrackIds) {
    scheduleDedupe.clearTrack(trackId);
    panicTrack(trackId);
    for (const scheduled of launcherAudioVoices) {
      if (scheduled.trackId === trackId) launcherAudioVoices.delete(scheduled);
    }
  }
}

/** Cancel only obsolete lookahead work, preserving voices already sounding. */
export function invalidateLauncherLookahead(
  trackId: string,
  fromCtxTime: number,
): void {
  scheduleDedupe.clearTrackFrom(trackId, fromCtxTime);
  panicTrackFrom(trackId, fromCtxTime);
  capLauncherAudioVoicesAt(trackId, fromCtxTime);
}
