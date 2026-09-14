import { useCallback, useEffect, useState } from "react";
import { ExportDialog } from "./common/ExportDialog";
import { ProjectFileOverlay } from "./common/ProjectFileOverlay";
import { RecoveryNotices } from "./common/RecoveryNotices";
import { ShortcutHelp } from "./common/ShortcutHelp";
import { Onboarding } from "./onboarding/Onboarding";
import { TopBar } from "./layout/TopBar";
import { LeftBrowser } from "./layout/LeftBrowser";
import { RightInspector } from "./layout/RightInspector";
import { BottomPanel } from "./layout/BottomPanel";
import { MainArea } from "./layout/MainArea";
import { useUiStore } from "@/state/uiStore";
import { engine } from "@/audio/engine";
import { startTransportClock, stopTransportClock } from "@/audio/transport";
import { startScheduler, stopScheduler, resyncScheduleAt } from "@/audio/scheduler";
import { installMetronome } from "@/audio/metronome";
import { subscribeMixerSync } from "@/audio/tracks/trackGraph";
import { installClipScheduler } from "@/audio/clipScheduler";
import { ensureAllInstruments } from "@/audio/instruments/hosting";
import { subscribeDeviceSync } from "@/audio/devices/chain";
import { startAutosave, loadLatestProject } from "@/storage/autosave";
import {
  installProjectFileSession,
  markCurrentProjectFileClean,
} from "@/storage/projectFileSession";
import { installRecoverySessionController } from "@/storage/recoverySessionController";
import { loadSampleMetadata } from "@/storage/opfs";
import { subscribePositionDiscontinuity } from "@/audio/positionBus";
import { cleanupPlayback, handlePlaybackDiscontinuity } from "@/audio/playbackLifecycle";
import { subscribeTrackLifecycle } from "@/audio/tracks/lifecycle";
import { installLauncherController } from "@/audio/launcherController";
import { installSamplePrefetch } from "@/audio/samplePrefetch";
import { subscribeAudioClipEditLifecycle } from "@/audio/clipEditLifecycle";
import { setMeterBusActive } from "@/audio/meterBus";
import { installPerfOverlay, isPerfOverlayEnabled, recordRender } from "@/lib/perf";
import { installGlobalShortcuts } from "./shortcuts";
import s from "./App.module.css";

const PERF_ENABLED = isPerfOverlayEnabled();

export function App() {
  if (PERF_ENABLED) recordRender("App");
  const toast = useUiStore((st) => st.toast);
  const bottomVisible = useUiStore((st) => st.bottomVisible);
  const mainView = useUiStore((st) => st.mainView);
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);

  useEffect(() => installPerfOverlay(), []);

  useEffect(() => {
    const unsubTransport = subscribePositionDiscontinuity((event) =>
      handlePlaybackDiscontinuity(event, resyncScheduleAt),
    );
    const unsubTrackLifecycle = subscribeTrackLifecycle();
    const stopLauncherController = installLauncherController();
    const stopSamplePrefetch = installSamplePrefetch();
    const stopProjectFileSession = installProjectFileSession();
    const unsubAudioClipEdits = subscribeAudioClipEditLifecycle();
    void loadSampleMetadata();
    let disposed = false;
    let stopAutosave: (() => void) | null = null;
    let stopRecoverySession: (() => void) | null = null;
    void loadLatestProject().then((loaded) => {
      if (!disposed) {
        if (loaded) markCurrentProjectFileClean();
        stopAutosave = startAutosave();
        stopRecoverySession = installRecoverySessionController();
      }
    });
    let stop: (() => void) | null = null;
    let stopMetronome: (() => void) | null = null;
    const stopMixer = subscribeMixerSync();
    const stopDevices = subscribeDeviceSync();
    let stopClipScheduler: (() => void) | null = null;
    const unsub = engine.onReady(() => {
      stop = startTransportClock();
      stopMetronome = installMetronome();
      stopClipScheduler = installClipScheduler();
      ensureAllInstruments();
      startScheduler();
    });
    return () => {
      disposed = true;
      unsub();
      unsubTransport();
      unsubTrackLifecycle();
      stopLauncherController();
      stopSamplePrefetch();
      stopProjectFileSession();
      unsubAudioClipEdits();
      if (stop) stop();
      else stopTransportClock();
      stopMetronome?.();
      stopScheduler();
      cleanupPlayback();
      stopMixer();
      stopDevices();
      stopClipScheduler?.();
      stopAutosave?.();
      stopRecoverySession?.();
    };
  }, []);

  useEffect(() => {
    setMeterBusActive(mainView === "mixer");
    return () => setMeterBusActive(false);
  }, [mainView]);

  useEffect(() => {
    return installGlobalShortcuts({
      toggleHelp: () => setShortcutHelpOpen((open) => !open),
      closeHelp: () => setShortcutHelpOpen(false),
    });
  }, []);

  const toastClass = toast?.kind === "error" ? s.error : toast?.kind === "success" ? s.success : "";
  const openExport = useCallback(() => setExportOpen(true), []);
  const closeExport = useCallback(() => setExportOpen(false), []);

  return (
    <div className={s.root} style={{ ["--bottom-h" as string]: bottomVisible ? "240px" : "32px" }}>
      <div className={s.topbar}>
        <TopBar onExport={openExport} />
      </div>
      <div className={s.left}>
        <LeftBrowser />
      </div>
      <div className={s.main}>
        <MainArea />
      </div>
      <div className={s.right}>
        <RightInspector />
      </div>
      <div className={s.bottom}>
        <BottomPanel />
      </div>
      {toast && <div className={`${s.toast} ${toastClass}`}>{toast.message}</div>}
      <RecoveryNotices />
      <ProjectFileOverlay />
      <ExportDialog open={exportOpen} onClose={closeExport} />
      <ShortcutHelp open={shortcutHelpOpen} onClose={() => setShortcutHelpOpen(false)} />
      <Onboarding />
    </div>
  );
}
