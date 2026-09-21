import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { AudioStartOverlay } from "./common/AudioStartOverlay";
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
import { MediumRail } from "./responsive/MediumRail";
import { MobileNavigation } from "./responsive/MobileNavigation";
import { PanelResizeHandle } from "./responsive/PanelResizeHandle";
import { ResponsivePanelSheet } from "./responsive/ResponsivePanelSheet";
import { useResponsiveLayout } from "./responsive/useResponsiveLayout";
import { PANEL_SIZE_RANGES } from "./responsive/layoutPreferences";
import { useUiStore } from "@/state/uiStore";
import { t } from "@/i18n";
import { engine } from "@/audio/engine";
import { installMobileAudioLifecycle } from "@/audio/mobileAudioLifecycle";
import { startTransportClock, stopTransportClock } from "@/audio/transport";
import { startScheduler, stopScheduler, resyncScheduleAt } from "@/audio/scheduler";
import { installMetronome } from "@/audio/metronome";
import { installAutomationScheduler } from "@/audio/automation";
import { installMidiInput } from "@/audio/midi";
import { installRecordingLifecycle } from "@/audio/recording";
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
  const overlayPanel = useUiStore((state) => state.overlayPanel);
  const setOverlayPanel = useUiStore((state) => state.setOverlayPanel);
  const leftPanelWidth = useUiStore((state) => state.leftPanelWidth);
  const rightPanelWidth = useUiStore((state) => state.rightPanelWidth);
  const bottomPanelHeight = useUiStore((state) => state.bottomPanelHeight);
  const setPanelSize = useUiStore((state) => state.setPanelSize);
  const persistPanelSizes = useUiStore((state) => state.persistPanelSizes);
  const mainView = useUiStore((st) => st.mainView);
  const compactView = useUiStore((state) => state.compactView);
  const layoutMode = useResponsiveLayout();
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
    const stopMobileAudioLifecycle = installMobileAudioLifecycle();
    const stopMidiInput = installMidiInput();
    const stopRecordingLifecycle = installRecordingLifecycle();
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
    // Mixer and device nodes must exist before stopped-position automation is
    // applied by its engine-ready listener.
    const stopAutomation = installAutomationScheduler();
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
      stopMobileAudioLifecycle();
      stopRecordingLifecycle();
      stopMidiInput();
      stopAutomation();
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
    const activeView = layoutMode === "compact" ? compactView : mainView;
    setMeterBusActive(activeView === "mixer");
    return () => setMeterBusActive(false);
  }, [compactView, layoutMode, mainView]);

  useEffect(() => {
    return installGlobalShortcuts({
      toggleHelp: () => setShortcutHelpOpen((open) => !open),
      closeHelp: () => setShortcutHelpOpen(false),
    });
  }, []);

  const toastClass = toast?.kind === "error" ? s.error : toast?.kind === "success" ? s.success : "";
  const openExport = useCallback(() => setExportOpen(true), []);
  const closeExport = useCallback(() => setExportOpen(false), []);
  const closeOverlayPanel = useCallback(() => setOverlayPanel(null), [setOverlayPanel]);
  const bottomHeight = bottomVisible ? bottomPanelHeight : 32;
  const layoutStyle = {
    "--left-panel-w": `${leftPanelWidth}px`,
    "--right-panel-w": `${rightPanelWidth}px`,
    "--bottom-panel-h": `${bottomHeight}px`,
  } as CSSProperties;

  return (
    <div className={s.root} style={layoutStyle} data-layout={layoutMode}>
      <div className={s.topbar}>
        <TopBar onExport={openExport} />
      </div>
      <div className={s.left}>
        {layoutMode === "expanded" ? <LeftBrowser /> : null}
        {layoutMode === "medium" ? <MediumRail /> : null}
      </div>
      <div className={s.main}>
        <MainArea layoutMode={layoutMode} />
      </div>
      <div className={s.right}>{layoutMode === "expanded" ? <RightInspector /> : null}</div>
      <div className={s.bottom}>{layoutMode !== "compact" ? <BottomPanel /> : null}</div>
      <div className={s.mobileNav}>{layoutMode === "compact" ? <MobileNavigation /> : null}</div>

      {layoutMode === "expanded" ? (
        <>
          <PanelResizeHandle
            className={s.leftResize}
            axis="x"
            direction={1}
            value={leftPanelWidth}
            min={PANEL_SIZE_RANGES.left.min}
            max={PANEL_SIZE_RANGES.left.max}
            label={t("workspace.browserResize")}
            onChange={(value) => setPanelSize("left", value)}
            onCommit={persistPanelSizes}
          />
          <PanelResizeHandle
            className={s.rightResize}
            axis="x"
            direction={-1}
            value={rightPanelWidth}
            min={PANEL_SIZE_RANGES.right.min}
            max={PANEL_SIZE_RANGES.right.max}
            label={t("workspace.inspectorResize")}
            onChange={(value) => setPanelSize("right", value)}
            onCommit={persistPanelSizes}
          />
        </>
      ) : null}
      {layoutMode !== "compact" && bottomVisible ? (
        <PanelResizeHandle
          className={s.bottomResize}
          axis="y"
          direction={-1}
          value={bottomPanelHeight}
          min={PANEL_SIZE_RANGES.bottom.min}
          max={PANEL_SIZE_RANGES.bottom.max}
          label={t("workspace.editorResize")}
          onChange={(value) => setPanelSize("bottom", value)}
          onCommit={persistPanelSizes}
        />
      ) : null}

      <ResponsivePanelSheet
        open={layoutMode !== "expanded" && overlayPanel === "browser"}
        side="left"
        title={t("workspace.browser")}
        onClose={closeOverlayPanel}
      >
        <LeftBrowser />
      </ResponsivePanelSheet>
      <ResponsivePanelSheet
        open={layoutMode !== "expanded" && overlayPanel === "inspector"}
        side="right"
        title={t("workspace.inspector")}
        onClose={closeOverlayPanel}
      >
        <RightInspector />
      </ResponsivePanelSheet>

      {toast ? (
        <div className={`${s.toast} ${toastClass}`} role="status" aria-live="polite">
          {toast.message}
        </div>
      ) : null}
      <RecoveryNotices />
      <ProjectFileOverlay />
      <AudioStartOverlay />
      <ExportDialog open={exportOpen} onClose={closeExport} />
      <ShortcutHelp open={shortcutHelpOpen} onClose={() => setShortcutHelpOpen(false)} />
      <Onboarding />
    </div>
  );
}
