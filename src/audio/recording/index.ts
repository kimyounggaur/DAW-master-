import { useProjectStore } from "@/state/projectStore";
import { useRecordingStore } from "@/state/recordingStore";
import { useTransportStore } from "@/state/transportStore";
import { subscribePositionDiscontinuity } from "@/audio/positionBus";
import { getAudioRecordingCapability } from "./capability";
import { audioRecordingController } from "./controller";
import type { AudioRecordingResult, StartAudioRecordingOptions } from "./types";
import { t } from "@/i18n";

export {
  AUDIO_INPUT_CONSTRAINTS,
  AudioRecordingController,
  audioRecordingController,
  getRecordingProjectTarget,
  placeRecordedAudioClip,
} from "./controller";
export type {
  AudioRecordingDependencies,
  RecorderNodeLike,
  RecordingPlacement,
  RecordingProjectTargetSnapshot,
} from "./controller";
export { getAudioRecordingCapability } from "./capability";
export type {
  AudioRecordingCapability,
  AudioRecordingPreferences,
  AudioRecordingResult,
  StartAudioRecordingOptions,
} from "./types";

export function startAudioRecording(options: StartAudioRecordingOptions): Promise<string> {
  return audioRecordingController.start(options);
}

export function stopRecording(): Promise<AudioRecordingResult | null> {
  return audioRecordingController.stop();
}

export function cancelRecording(): Promise<void> {
  return audioRecordingController.cancel();
}

let installedCleanup: (() => void) | null = null;

/**
 * Finalize once on transport pause/stop, reject project replacement races, and
 * smooth live changes to the monitoring preference.
 */
export function installRecordingLifecycle(): () => void {
  if (installedCleanup) return installedCleanup;
  let cancellingSessionId: string | null = null;
  let stoppingSessionId: string | null = null;

  const cancelFor = (reason: string): void => {
    const sessionId = audioRecordingController.activeSessionId;
    if (!sessionId || cancellingSessionId === sessionId) return;
    cancellingSessionId = sessionId;
    void audioRecordingController.cancel(reason).catch(() => undefined);
  };
  const stopForTransport = (): void => {
    const sessionId = audioRecordingController.activeSessionId;
    if (!sessionId || stoppingSessionId === sessionId || cancellingSessionId === sessionId) return;
    stoppingSessionId = sessionId;
    void stopRecording().catch(() => undefined);
  };

  const unsubscribeTransport = useTransportStore.subscribe((state, previous) => {
    if (
      (state.loop.enabled !== previous.loop.enabled ||
        state.loop.startBeat !== previous.loop.startBeat ||
        state.loop.endBeat !== previous.loop.endBeat) &&
      audioRecordingController.activeSessionId
    ) {
      cancelFor(t("recording.cancelledLoopChange"));
      return;
    }
    if (
      state.commandRevision !== previous.commandRevision &&
      audioRecordingController.activeSessionId
    ) {
      if (state.lastCommand === "play") {
        if (!audioRecordingController.isAnchoringTransport) {
          cancelFor(t("recording.cancelledPlayCommand"));
        }
      } else {
        stopForTransport();
      }
    }
  });
  const unsubscribeProject = useProjectStore.subscribe((state, previous) => {
    if (!audioRecordingController.activeSessionId) return;
    if (state.projectLoadRevision !== previous.projectLoadRevision) {
      cancelFor(t("recording.cancelledProjectChange"));
      return;
    }
    if (
      state.project.meta.bpm !== previous.project.meta.bpm ||
      state.project.meta.timeSig[0] !== previous.project.meta.timeSig[0] ||
      state.project.meta.timeSig[1] !== previous.project.meta.timeSig[1]
    ) {
      cancelFor(t("recording.cancelledTimelineChange"));
    }
  });
  const unsubscribePosition = subscribePositionDiscontinuity((event) => {
    if (!audioRecordingController.activeSessionId) return;
    if (event.reason === "pause" || event.reason === "stop") {
      stopForTransport();
      return;
    }
    if (event.reason === "play") {
      if (!audioRecordingController.isAnchoringTransport) {
        cancelFor(t("recording.cancelledPlayCommand"));
      }
    } else if (event.reason === "seek") {
      if (stoppingSessionId === audioRecordingController.activeSessionId && event.beat === 0) {
        return;
      }
      cancelFor(t("recording.cancelledPositionChange"));
    } else if (event.reason === "bpm") {
      cancelFor(t("recording.cancelledTempoChange"));
    } else if (event.reason === "loop") {
      cancelFor(t("recording.cancelledLoopChange"));
    } else if (event.reason === "project-load") {
      cancelFor(t("recording.cancelledProjectChange"));
    } else if (event.reason === "visibility") {
      cancelFor(t("recording.cancelledVisibilityChange"));
    }
  });
  const unsubscribePreferences = useRecordingStore.subscribe((state, previous) => {
    if (state.preferences.monitoring !== previous.preferences.monitoring) {
      audioRecordingController.updateMonitoring(state.preferences.monitoring);
    }
  });

  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") {
      cancelFor(t("recording.cancelledPageHidden"));
    }
  };
  const onPageHide = (): void => {
    cancelFor(t("recording.cancelledPageLeave"));
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", onPageHide);
  }

  useRecordingStore.setState({ capability: getAudioRecordingCapability() });
  const cleanup = (): void => {
    unsubscribeTransport();
    unsubscribeProject();
    unsubscribePosition();
    unsubscribePreferences();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", onPageHide);
    }
    if (audioRecordingController.activeSessionId) {
      void cancelRecording().catch(() => undefined);
    }
    if (installedCleanup === cleanup) installedCleanup = null;
  };
  installedCleanup = cleanup;
  return cleanup;
}
