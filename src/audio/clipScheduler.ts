import type { AudioClip } from "@/model/clip";
import { getDecodedSample, getDecodedSampleSync } from "@/storage/opfs";
import { useLauncherStore } from "@/state/launcherStore";
import { useProjectStore } from "@/state/projectStore";
import { useTransportStore } from "@/state/transportStore";
import {
  collectEvents,
  type AudioScheduledEvent,
  type ClipEventOccurrence,
  type DrumScheduledEvent,
  type NoteScheduledEvent,
} from "./clipEvents";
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

function reserveClipEvent(
  trackId: string,
  clipId: string,
  scope: ScheduleScope,
  occurrence: ClipEventOccurrence,
  eventId: string,
  scheduledAt: number,
  options?: ScheduleReservationOptions,
) {
  return scheduleDedupe.reserve(
    {
      generation: scope.generation,
      source: scope.source,
      owner: `${clipId}:${occurrence.owner}`,
      event: `${scope.loopCycle}:${occurrence.index}:${eventId}`,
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
      if (!engine.ctx) return;
      const generation = segment?.generation ?? currentGeneration();
      const loopCycle = segment?.loopCycle ?? 0;
      const rawFromBeat = segment?.rawFromBeat ?? fromBeat;
      const rawToBeat = segment?.rawToBeat ?? toBeat;
      const rawBeatOffset = segment?.rawBeatOffset ?? 0;
      const project = useProjectStore.getState().project;
      const launcher = useLauncherStore.getState();
      const events = collectEvents(project, fromBeat, toBeat, {
        includeLauncher: true,
        includeMetronome: false,
        launcher: {
          active: launcher.active,
          pending: launcher.pending,
          rawFromBeat,
          rawToBeat,
          rawBeatOffset,
        },
      });

      for (const event of events) {
        if (event.kind === "metronome") continue;
        const scope: ScheduleScope = {
          generation,
          loopCycle,
          source: event.source,
        };
        if (event.kind === "drum") {
          scheduleDrumEvent(event, beatToCtxTime, scope);
        } else if (event.kind === "note") {
          scheduleNoteEvent(event, beatToCtxTime, scope);
        } else {
          scheduleAudioEvent(event, beatToCtxTime, scope);
        }
      }

      promoteAudibleLauncherChanges(
        project.tracks.map((track) => track.id),
        launcher,
        rawToBeat,
        rawBeatOffset,
        beatToCtxTime,
      );
    },
  );
}

function promoteAudibleLauncherChanges(
  trackIds: readonly string[],
  launcher: ReturnType<typeof useLauncherStore.getState>,
  rawToBeat: number,
  rawBeatOffset: number,
  beatToCtxTime: (beat: number) => number,
): void {
  for (const trackId of trackIds) {
    const pending = launcher.pending[trackId];
    if (!pending || pending.launchAtBeat > rawToBeat) continue;
    const switchBeat = pending.launchAtBeat - rawBeatOffset;
    if (beatToCtxTime(switchBeat) > engine.currentTime + 1e-6) continue;
    launcher.setActive(
      trackId,
      pending.clipId === null
        ? null
        : {
            clipId: pending.clipId,
            launchedAtBeat: pending.launchAtBeat,
            launchId: pending.launchId,
          },
    );
    launcher.setPending(trackId, null);
  }
}

function scheduleDrumEvent(
  event: DrumScheduledEvent,
  beatToCtxTime: (beat: number) => number,
  scope: ScheduleScope,
): void {
  const instrument = getOrCreateInstrument(event.trackId);
  if (!instrument || instrument.kind !== "drumSampler") return;
  const when = beatToCtxTime(event.beat) + event.timeOffsetSeconds;
  const token = reserveClipEvent(
    event.trackId,
    event.clipId,
    scope,
    event.occurrence,
    event.eventId,
    when,
  );
  if (!token) return;
  try {
    instrument.impl.trigger(event.row, event.velocity, when);
  } catch (error) {
    scheduleDedupe.release(token);
    throw error;
  }
}

function scheduleNoteEvent(
  event: NoteScheduledEvent,
  beatToCtxTime: (beat: number) => number,
  scope: ScheduleScope,
): void {
  const instrument = getOrCreateInstrument(event.trackId);
  if (!instrument || instrument.kind !== "simpleSynth") return;
  const when = beatToCtxTime(event.beat);
  const token = reserveClipEvent(
    event.trackId,
    event.clipId,
    scope,
    event.occurrence,
    event.eventId,
    when,
  );
  if (!token) return;
  try {
    instrument.impl.noteOn(event.pitch, event.velocity, when);
    instrument.impl.noteOff(event.pitch, beatToCtxTime(event.endBeat));
  } catch (error) {
    scheduleDedupe.release(token);
    throw error;
  }
}

function scheduleAudioEvent(
  event: AudioScheduledEvent,
  beatToCtxTime: (beat: number) => number,
  scope: ScheduleScope,
): void {
  const ctx = engine.ctx;
  if (!ctx) return;
  const { clip } = event;
  const bpm = useProjectStore.getState().project.meta.bpm;
  const buffer = getDecodedSampleSync(clip.sampleId);
  if (!buffer) {
    void getDecodedSample(clip.sampleId).catch((error: unknown) => {
      console.error("Failed to warm audio clip sample", error);
    });
    return;
  }

  const trackNode = getOrCreateTrackNode(event.trackId);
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
  const launcherHardStopCtxTime =
    event.hardStopBeat === undefined
      ? undefined
      : beatToCtxTime(event.hardStopBeat);
  const hardStopCtxTime = minimumDefinedTime(
    loopHardStopCtxTime,
    launcherHardStopCtxTime,
  );
  const playback = computeAudioClipWindow({
    bpm,
    clipLengthBeats: clip.lengthBeats,
    clipOffsetBeats: clip.offsetBeats,
    pitchSemitones: clip.pitchSemitones,
    windowLocalFromBeat: event.localFromBeat,
    windowLocalToBeat: event.localToBeat,
    windowStartCtxTime: beatToCtxTime(event.beat),
    nowCtxTime: ctx.currentTime,
    bufferDurationSeconds: buffer.duration,
    ...(hardStopCtxTime === undefined ? {} : { hardStopCtxTime }),
  });
  if (!playback) return;

  const token = reserveClipEvent(
    event.trackId,
    clip.id,
    scope,
    event.occurrence,
    event.eventId,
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
    source.playbackRate.setValueAtTime(playback.playbackRate, playback.startsAt);
    scheduleClipGainEnvelope(gain.gain, clip, bpm, playback);
    source.connect(gain).connect(trackNode.input);
    voice = registerVoice({
      source,
      gain,
      owner: {
        kind: "audio-clip",
        trackId: event.trackId,
        clipId: clip.id,
        id: `${clip.id}:${event.occurrence.owner}:${event.occurrence.index}`,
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
        trackId: event.trackId,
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

export function scheduleClipGainEnvelope(
  param: AudioParam,
  clip: Readonly<AudioClip>,
  bpm: number,
  playback: Readonly<AudioClipWindow>,
): void {
  const duration = playback.endsAt - playback.startsAt;
  if (duration <= 0) return;
  const clipGain = Number.isFinite(clip.gainDb) ? 10 ** (clip.gainDb / 20) : 1;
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
    param.linearRampToValueAtTime(
      clipGain *
        clipEnvelopeGainAt(
          envelopeTime,
          playback.envelopeDurationSeconds,
          fades,
        ),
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
      scheduled.source.stop(boundaryCtxTime);
      scheduled.voice.updateEndsAt(boundaryCtxTime);
      scheduled.endsAt = boundaryCtxTime;
    } catch {
      scheduled.voice.abort();
      launcherAudioVoices.delete(scheduled);
    }
  }
}

export function clearAudioPlayback(): void {
  scheduleDedupe.clear();
  panic();
  launcherAudioVoices.clear();
}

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

export function invalidateLauncherLookahead(
  trackId: string,
  fromCtxTime: number,
): void {
  scheduleDedupe.clearTrackFrom(trackId, fromCtxTime);
  panicTrackFrom(trackId, fromCtxTime);
  capLauncherAudioVoicesAt(trackId, fromCtxTime);
}
